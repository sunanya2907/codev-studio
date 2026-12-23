#!/usr/bin/env node
// Build Core sandbox runner: takes a generated project and PROVES it works, by actually running it.
//
//   install -> prisma validate -> prisma generate -> (temporary PostgreSQL) db push -> seed -> tsc -> next build -> smoke test
//
// It is deliberately plain Node with no dependencies: it ships inside a container (sandbox/Dockerfile) that does not contain
// the studio's code. It does not interpret errors; it returns the raw output of every step (lib/build/error-parser.ts in the
// studio turns that into "file:line: message").
//
//   node runner.mjs --in project.json --out report.json            files on disk (dev, CI, local sandbox)
//   RUNNER_IN_URI=gs://b/in.json.gz RUNNER_OUT_URI=gs://b/out.json  Google Cloud Storage (Cloud Run Jobs)
//
// project.json = { "files": [{ "path": "app/page.tsx", "content": "..." }, ...] }   (gzip is detected automatically)
// Untrusted code runs here: the child processes get a minimal environment (none of the runner's own variables), and npm
// install runs with --ignore-scripts so a dependency cannot execute code while installing.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { runSecurityProbes, summarizeAudit } from "./probes.mjs";
import { journeyVerdict, runJourneys } from "./journeys.mjs";
import { runBrowser } from "./browser.mjs";

const IS_WIN = process.platform === "win32";
const MAX_FILES = 3000;
const MAX_BYTES = 25 * 1024 * 1024;
const OUTPUT_CAP = 60_000; // chars of output kept per step

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the kept end starts at a whole line: a line cut in half ("age.tsx(211,5): error ..." of "app/account/privacy/page.tsx") would be
// read as an error in a file that does not exist, and the Fixer would write that file
export const tail = (s, n = OUTPUT_CAP) => {
  if (s.length <= n) return s;
  const end = s.slice(-n);
  const nl = end.indexOf("\n");
  return "...(cut)...\n" + (nl >= 0 && nl < end.length - 1 ? end.slice(nl + 1) : end);
};

// ---------------------------------------------------------------- process helpers
function killTree(child) {
  try {
    if (IS_WIN) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
    else process.kill(-child.pid, "SIGKILL"); // negative pid = the whole process group (npm -> node -> next ...)
  } catch {
    /* already gone */
  }
}

/** Runs a command, returns { code, output, timedOut, ms }. Never throws. */
function run(cmd, args, { cwd, env, timeoutMs = 300_000, detaches = false }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = "";
    let timedOut = false;
    let child;
    try {
      // Windows: npm and npx are .cmd files and need a shell. Real programs (psql, initdb, node) must NOT get one: the shell would
      // split "C:\\Program Files" and every SQL text at its spaces and quotes.
      const shell = IS_WIN && /^(npm|npx)$/.test(cmd);
      child = spawn(cmd, args, { cwd, env, shell, detached: !IS_WIN, windowsHide: true, stdio: detaches && IS_WIN ? "ignore" : ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ code: 127, output: `Could not start ${cmd}: ${e.message}`, timedOut: false, ms: 0 });
    }
    const add = (d) => {
      output += d.toString();
      if (output.length > OUTPUT_CAP * 3) output = output.slice(-OUTPUT_CAP * 2); // never grow without limit
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 127, output: output + `\n${e.message}`, timedOut, ms: Date.now() - started });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output, timedOut, ms: Date.now() - started });
    });
  });
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

async function waitForPort(port, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await new Promise((r) => {
      const c = net.connect(port, "127.0.0.1");
      c.on("connect", () => (c.destroy(), r(true)));
      c.on("error", () => r(false));
    });
    if (ok) return true;
    await sleep(300);
  }
  return false;
}

// ---------------------------------------------------------------- input / output (disk or Google Cloud Storage)
let token = null; // { value, until }: kept until a minute before it expires (the progress file is written many times)
async function gcsToken() {
  if (token && Date.now() < token.until) return token.value;
  // Inside Cloud Run the service account's token comes from the metadata server.
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", { headers: { "Metadata-Flavor": "Google" } });
  if (!r.ok) throw new Error(`metadata token: HTTP ${r.status}`);
  const j = await r.json();
  token = { value: j.access_token, until: Date.now() + Math.max(0, (Number(j.expires_in) || 300) - 60) * 1000 };
  return token.value;
}
const parseGs = (uri) => {
  const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri);
  if (!m) throw new Error(`Not a gs:// URI: ${uri}`);
  return { bucket: m[1], object: m[2] };
};

async function readInput() {
  let buf;
  const uri = process.env.RUNNER_IN_URI;
  if (uri) {
    const { bucket, object } = parseGs(uri);
    const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`, { headers: { Authorization: `Bearer ${await gcsToken()}` } });
    if (!r.ok) throw new Error(`download ${uri}: HTTP ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  } else {
    const file = arg("in");
    if (!file) throw new Error("Usage: node runner.mjs --in project.json --out report.json");
    buf = fs.readFileSync(file);
  }
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  return JSON.parse(buf.toString("utf8"));
}

async function uploadGs(uri, body) {
  const { bucket, object } = parseGs(uri);
  const r = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(object)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await gcsToken()}`, "Content-Type": "application/json" },
    body,
  });
  if (!r.ok) throw new Error(`upload ${uri}: HTTP ${r.status}`);
}

async function writeOutput(report) {
  const body = JSON.stringify(report);
  const uri = process.env.RUNNER_OUT_URI;
  if (uri) await uploadGs(uri, body);
  else fs.writeFileSync(arg("out") || "report.json", body);
}

// ---------------------------------------------------------------- live progress
/**
 * Tells the studio which step runs while the check goes on, for its progress panel: one
 * `[runner] STEP {"name":"build","status":"working"}` line on stderr per change (the local sandbox reads them, Cloud Run keeps
 * them in the container log) and, with `upload` (RUNNER_PROGRESS_URI on Cloud Run), the latest status of every step as a small
 * JSON file that the studio reads while it waits. It never throws and never changes the check: the report is what counts.
 *
 * @param {{ write?: (line: string) => void, upload?: ((body: string) => Promise<unknown>) | null, minGapMs?: number, now?: () => number }} [opts]
 * @returns {{ step: (name: string, status: string, ms?: number) => void, steps: () => { name: string, status: string, ms?: number }[], flush: () => Promise<void> }}
 */
export function progressReporter({ write = (line) => console.error(line), upload = null, minGapMs = 1500, now = Date.now } = {}) {
  const latest = new Map(); // name -> { name, status, ms? }, in the order the steps started
  const startedAt = new Map();
  let timer = null;
  let inFlight = null;
  let again = false;
  let last = 0;
  const send = () => {
    timer = null;
    if (!upload) return Promise.resolve();
    if (inFlight) {
      again = true;
      return inFlight;
    }
    last = now();
    const body = JSON.stringify({ steps: [...latest.values()] });
    inFlight = Promise.resolve()
      .then(() => upload(body))
      .catch(() => {}) // a progress file that could not be written changes nothing
      .finally(() => {
        inFlight = null;
        if (again) {
          again = false;
          schedule();
        }
      })
      .then(() => undefined);
    return inFlight;
  };
  const schedule = () => {
    if (!upload || timer) return;
    timer = setTimeout(send, Math.max(0, minGapMs - (now() - last)));
    timer.unref?.();
  };
  return {
    step(name, status, ms) {
      if (latest.get(name)?.status === status) return; // the same news twice
      if (status === "working") startedAt.set(name, now());
      // a step that measured no time of its own (the security probes) gets the time since it started
      const took = status === "working" ? undefined : typeof ms === "number" && ms > 0 ? ms : startedAt.has(name) ? now() - startedAt.get(name) : ms;
      const entry = { name, status, ...(typeof took === "number" ? { ms: Math.round(took) } : {}) };
      latest.set(name, entry);
      try {
        write(`[runner] STEP ${JSON.stringify(entry)}`);
      } catch {
        /* stderr closed: nothing to tell */
      }
      schedule();
    },
    steps: () => [...latest.values()].map((s) => ({ ...s })),
    /** Sends what is waiting now (for tests; the runner itself never waits for its progress file). */
    flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      return upload ? send() : Promise.resolve();
    },
  };
}

function writeProject(dir, project) {
  const files = project?.files;
  if (!Array.isArray(files) || !files.length) throw new Error("The project has no files.");
  if (files.length > MAX_FILES) throw new Error(`Too many files (${files.length}).`);
  let bytes = 0;
  for (const f of files) {
    if (typeof f?.path !== "string" || typeof f?.content !== "string") throw new Error("Bad file entry.");
    const rel = path.posix.normalize(f.path.replace(/\\/g, "/"));
    if (!rel || rel.startsWith("/") || rel.startsWith("..") || rel.includes("/../") || /^[a-zA-Z]:/.test(rel)) throw new Error(`Unsafe path: ${f.path}`);
    bytes += f.content.length;
    if (bytes > MAX_BYTES) throw new Error("The project is too large.");
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content);
  }
  return files.map((f) => path.posix.normalize(f.path.replace(/\\/g, "/")));
}

// ---------------------------------------------------------------- temporary database
export function findPgBin() {
  const exe = (n) => n + (IS_WIN ? ".exe" : "");
  const dirs = (process.env.PATH || "").split(path.delimiter);
  for (const base of IS_WIN ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "PostgreSQL")] : ["/usr/lib/postgresql"]) {
    try {
      for (const v of fs.readdirSync(base).sort((a, b) => Number(b) - Number(a))) dirs.push(path.join(base, v, "bin"));
    } catch {
      /* no system postgres */
    }
  }
  return dirs.find((d) => d && fs.existsSync(path.join(d, exe("pg_ctl"))) && fs.existsSync(path.join(d, exe("initdb"))));
}

async function startTempPostgres(root, env) {
  if (process.env.RUNNER_DB_URL) return { url: process.env.RUNNER_DB_URL, stop: async () => {} };
  if (process.env.RUNNER_NO_POSTGRES) return null; // e.g. a developer machine without PostgreSQL: the database steps are skipped (and reported as such)
  const bin = findPgBin();
  if (!bin) return null;
  const exe = (n) => path.join(bin, n + (IS_WIN ? ".exe" : ""));
  const data = path.join(root, "pgdata");
  const sock = path.join(root, "pgsock");
  fs.mkdirSync(sock, { recursive: true });
  const port = await freePort();
  const init = await run(exe("initdb"), ["-D", data, "-A", "trust", "-U", "postgres", "--no-sync", "-E", "UTF8", ...(IS_WIN ? ["--locale=C"] : [])], { cwd: root, env, timeoutMs: 60_000 });
  if (init.code !== 0) throw new Error("initdb failed: " + tail(init.output, 800));
  const start = await run(exe("pg_ctl"), ["-D", data, "-o", `-p ${port} ${IS_WIN ? "" : `-k ${sock} `}-c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off`, "-w", "-t", "40", "-l", path.join(root, "pg.log"), "start"], { cwd: root, env, timeoutMs: 60_000, detaches: true });
  if (start.code !== 0) throw new Error("pg_ctl start failed: " + tail(start.output, 800));
  const create = await run(exe("createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "app"], { cwd: root, env, timeoutMs: 30_000 });
  if (create.code !== 0) throw new Error("createdb failed: " + tail(create.output, 800));
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/app?schema=public`,
    stop: () => run(exe("pg_ctl"), ["-D", data, "-m", "immediate", "stop"], { cwd: root, env, timeoutMs: 30_000 }),
  };
}

/**
 * SQL access to the temporary database for the journeys (planting a test product, a reset token): psql, JSON out.
 * Every query must return rows (SELECT, or INSERT/UPDATE ... RETURNING): it is wrapped as WITH t AS (...) SELECT json_agg(t).
 */
export function psqlRunner(url, env, bin = findPgBin()) {
  const psql = bin ? path.join(bin, "psql" + (IS_WIN ? ".exe" : "")) : "psql";
  const target = String(url).replace(/\?.*$/, "");
  // Prisma stores times in UTC. Without this, now() on a machine in another time zone plants an "expired" link hours in the future.
  const utc = { ...env, PGTZ: "UTC" };
  return async (query) => {
    const r = await run(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", target, "-c", `WITH t AS (${query}) SELECT coalesce(json_agg(t), '[]'::json) FROM t`], { cwd: os.tmpdir(), env: utc, timeoutMs: 30_000 });
    if (r.code !== 0) throw new Error(tail(r.output, 600));
    const line = r.output.trim().split(/\r?\n/).filter(Boolean).pop() || "[]";
    return JSON.parse(line);
  };
}

// ---------------------------------------------------------------- schema guard
/**
 * `prisma generate` RUNS whatever a generator block names as its provider, so an AI-written schema must not be able to pick
 * one. Only the standard client generator, a PostgreSQL datasource that reads DATABASE_URL, and no output path are allowed.
 * Returns problems as "prisma/schema.prisma:<line>: <message>" (the format the studio's error parser understands).
 */
export function schemaGuard(text) {
  const problems = [];
  const lines = text.split(/\r?\n/);
  let block = null;
  lines.forEach((raw, i) => {
    const line = raw.replace(/\/\/.*$/, "").trim();
    const open = /^(generator|datasource)\s+\w+\s*\{/.exec(line);
    if (open) block = open[1];
    if (block) {
      const kv = /^(\w+)\s*=\s*(.+)$/.exec(line);
      if (kv) {
        const [, key, val] = kv;
        const at = `prisma/schema.prisma:${i + 1}:`;
        if (block === "generator") {
          if (key === "provider" && !/^"prisma-client-js"$/.test(val.trim())) problems.push(`${at} generator provider ${val.trim()} is not allowed; use "prisma-client-js".`);
          if (key === "output") problems.push(`${at} generator "output" is not allowed.`);
        } else {
          if (key === "provider" && !/^"postgresql"$/.test(val.trim())) problems.push(`${at} the datasource provider must be "postgresql".`);
          if (key === "url" && !/^env\("DATABASE_URL"\)$/.test(val.trim())) problems.push(`${at} the datasource url must be env("DATABASE_URL").`);
          if (key === "directUrl" || key === "shadowDatabaseUrl") problems.push(`${at} ${key} is not allowed.`);
        }
      }
      if (line.includes("}")) block = null;
    }
  });
  if (!/^\s*datasource\s+\w+\s*\{/m.test(text)) problems.push("prisma/schema.prisma:1: the schema has no datasource block.");
  return problems;
}

// ---------------------------------------------------------------- routes to open in the smoke test
export function routesFromFiles(files) {
  const pages = new Set();
  const apis = new Set();
  for (const f of files) {
    let m = /^app\/(.*?)\/?page\.(tsx|jsx|ts|js)$/.exec(f);
    if (m) {
      const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s)); // route groups (x) are not part of the URL
      if (segs.some((s) => s.startsWith("[") || s.startsWith("@"))) continue; // dynamic / parallel routes need real ids
      pages.add("/" + segs.join("/"));
      continue;
    }
    m = /^app\/api\/(.*?)\/?route\.(ts|js)$/.exec(f);
    if (m) {
      const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
      if (segs.some((s) => s.startsWith("["))) continue;
      apis.add("/api/" + segs.join("/"));
    }
  }
  return { pages: [...pages].sort().slice(0, 40), apis: [...apis].sort().slice(0, 40) };
}

// ---------------------------------------------------------------- the pipeline
async function verify(project) {
  const t0 = Date.now();
  const overallMs = Number(process.env.RUNNER_TIMEOUT_MS) || 15 * 60_000;
  const deadline = t0 + overallMs;
  const root = fs.mkdtempSync(path.join(process.env.RUNNER_TMP || os.tmpdir(), "bc-verify-"));
  const dir = path.join(root, "app");
  fs.mkdirSync(dir);
  const filePaths = writeProject(dir, project);

  const secret = randomBytes(24).toString("hex");
  const adminPassword = "Verify-" + randomBytes(6).toString("hex");
  // Minimal environment: nothing of the runner's own variables (tokens, keys) reaches the untrusted project.
  const baseEnv = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    LANG: "C.UTF-8",
    CI: "1",
    NO_COLOR: "1", // plain text output: the studio parses it
    FORCE_COLOR: "0",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_cache: process.env.RUNNER_NPM_CACHE || path.join(root, ".npm"),
    ...(IS_WIN ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, APPDATA: process.env.APPDATA, USERPROFILE: root } : {}),
    ...(process.env.RUNNER_NPM_REGISTRY ? { npm_config_registry: process.env.RUNNER_NPM_REGISTRY } : {}),
  };
  // Network plumbing some environments need (a proxy, a custom CA): only what the operator lists in RUNNER_PASS_ENV, nothing else.
  for (const k of (process.env.RUNNER_PASS_ENV || "").split(",").map((x) => x.trim()).filter(Boolean)) if (process.env[k] !== undefined) baseEnv[k] = process.env[k];
  for (const k of ["PRISMA_QUERY_ENGINE_LIBRARY", "PRISMA_SCHEMA_ENGINE_BINARY", "PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING", "PRISMA_ENGINES_MIRROR"]) if (process.env[k]) baseEnv[k] = process.env[k]; // test hooks / mirrors

  const steps = [];
  const status = new Map(); // name -> "ok" | "failed" | "skipped"
  const left = () => Math.max(5_000, deadline - Date.now());
  let db = null;
  let dbError = null;
  let envWithDb = { ...baseEnv, DATABASE_URL: "postgresql://u:p@127.0.0.1:1/none", SESSION_SECRET: secret, ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: adminPassword, NEXT_PUBLIC_APP_URL: "http://localhost:3000" };
  const pages = [];
  let audit = null;
  let probes = [];
  let journeys = [];
  let browser = { available: undefined, browser: [], shots: [] };
  // BROWSER_ENFORCE=0 in the studio arrives here as checks.browserEnforce === false: failures are reported, never a failed check
  const browserEnforced = project.checks?.browserEnforce !== false;

  // every step as it starts and ends: stderr (local sandbox, container log) and, on Cloud Run, the progress file
  const progressUri = process.env.RUNNER_PROGRESS_URI;
  const progress = progressReporter({ upload: progressUri ? (body) => uploadGs(progressUri, body) : null });
  const record = (name, st, ms, output, extra = {}) => {
    progress.step(name, st, ms);
    status.set(name, st);
    steps.push({ name, status: st, ms, output: tail(output || ""), ...extra });
  };
  const needs = (...names) => names.every((n) => status.get(n) === "ok");
  const skip = (name, reason) => record(name, "skipped", 0, "", { reason });
  const exec = async (name, cmd, args, opts = {}) => {
    progress.step(name, "working");
    const r = await run(cmd, args, { cwd: dir, env: opts.env || envWithDb, timeoutMs: Math.min(opts.timeoutMs || 300_000, left()) });
    const ok = r.code === 0 && !r.timedOut && (!opts.also || opts.also(r.output));
    record(name, ok ? "ok" : "failed", r.ms, r.output + (r.timedOut ? `\n[timed out after ${Math.round((opts.timeoutMs || 300_000) / 1000)}s]` : ""), r.timedOut ? { timedOut: true } : {});
    return r;
  };

  try {
    // 1. dependencies (scripts off: a package cannot run code while installing; prisma generate is run explicitly below)
    await exec("install", "npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error"], { env: baseEnv, timeoutMs: 420_000 });

    // 1b. known vulnerabilities in the (pinned) dependencies. Never fails the check: the studio applies its allowlist and the deploy gate.
    if (needs("install")) {
      const t = Date.now();
      progress.step("audit", "working");
      const r = await run("npm", ["audit", "--omit=dev", "--json"], { cwd: dir, env: baseEnv, timeoutMs: Math.min(90_000, left()) });
      try {
        audit = summarizeAudit(JSON.parse(r.output.slice(r.output.indexOf("{"))));
        record("audit", "ok", Date.now() - t, `${audit.findings.length} advisories: ${JSON.stringify(audit.counts)}`);
      } catch {
        record("audit", "skipped", Date.now() - t, "", { reason: "npm audit gave no usable answer (registry not reachable?)" });
      }
    } else skip("audit", "install failed");

    // 2. schema
    if (needs("install")) {
      let schemaText = "";
      try {
        schemaText = fs.readFileSync(path.join(dir, "prisma/schema.prisma"), "utf8");
      } catch {
        /* reported below */
      }
      const problems = schemaText ? schemaGuard(schemaText) : ["prisma/schema.prisma:1: the project has no prisma/schema.prisma."];
      if (problems.length) record("prisma-validate", "failed", 0, problems.join("\n")); // never run generate/validate on a schema that fails the guard
      else await exec("prisma-validate", "npx", ["--no-install", "prisma", "validate"]);
    } else skip("prisma-validate", "install failed");
    if (needs("prisma-validate")) await exec("prisma-generate", "npx", ["--no-install", "prisma", "generate"], { timeoutMs: 180_000 });
    else skip("prisma-generate", "schema invalid or install failed");

    // 3. the temporary database
    if (needs("prisma-generate")) {
      progress.step("db-push", "working"); // starting the temporary database is part of this step (it can take a while)
      try {
        db = await startTempPostgres(root, baseEnv);
      } catch (e) {
        dbError = e.message;
      }
      if (db) envWithDb = { ...envWithDb, DATABASE_URL: db.url };
    }
    if (db) await exec("db-push", "npx", ["--no-install", "prisma", "db", "push", "--skip-generate", "--accept-data-loss"], { timeoutMs: 180_000 });
    else skip("db-push", dbError ? `temporary database failed: ${dbError}` : needs("prisma-generate") ? "no PostgreSQL available in this sandbox" : "prisma generate failed");
    if (needs("db-push")) {
      // The scaffold's seed swallows its own errors and still exits 0, so we require its success message.
      await exec("seed", "node", ["prisma/seed.mjs"], { timeoutMs: 120_000, also: (o) => /Admin (created|ready):/.test(o) });
    } else skip("seed", "no database");

    // 4. compile: types first (fast, precise), then the real production build
    if (needs("prisma-generate")) await exec("typecheck", "npx", ["--no-install", "tsc", "--noEmit", "--pretty", "false"], { timeoutMs: 240_000 });
    else skip("typecheck", "prisma generate failed");
    const dbOk = !db || needs("db-push");
    if (needs("typecheck") && dbOk) await exec("build", "npx", ["--no-install", "next", "build"], { timeoutMs: 600_000 });
    else skip("build", !needs("typecheck") ? "type check failed" : "database step failed");

    // 5. run it: open every static page and GET API route
    if (needs("build") && (needs("seed") || !db)) {
      const port = await freePort();
      const started = Date.now();
      let log = "";
      progress.step("smoke", "working");
      const server = spawn("npx", ["--no-install", "next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: dir, env: { ...envWithDb, PORT: String(port), NODE_ENV: "production" }, shell: IS_WIN, detached: !IS_WIN, stdio: ["ignore", "pipe", "pipe"] });
      server.stdout.on("data", (d) => (log = (log + d).slice(-20_000)));
      server.stderr.on("data", (d) => (log = (log + d).slice(-20_000)));
      try {
        const up = await waitForPort(port, 60_000);
        if (!up) {
          record("smoke", "failed", Date.now() - started, `The production server did not start within 60 s.\n${log}`);
          skip("journeys", "the production server did not start");
          skip("browser", "the production server did not start");
          skip("security", "the production server did not start");
        } else {
          const { pages: pageRoutes, apis } = routesFromFiles(filePaths);
          const bad = [];
          for (const [kind, list] of [["page", pageRoutes], ["api", apis]]) {
            for (const route of list) {
              let st = 0;
              let body = "";
              try {
                const res = await fetch(`http://127.0.0.1:${port}${route}`, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
                st = res.status;
                if (kind === "page" && st < 400) body = (await res.text()).slice(0, 200_000);
              } catch (e) {
                st = 0;
                body = String(e.message || e);
              }
              const crashed = st >= 500 || st === 0 || (kind === "page" && /Application error: a (server|client)-side exception has occurred/.test(body));
              const missing = kind === "page" && st === 404;
              pages.push({ route, kind, status: st, ok: !crashed && !missing });
              if (crashed || missing) bad.push(`GET ${route} -> ${st === 0 ? "no response (" + body.slice(0, 120) + ")" : st}${missing ? " (page exists in the project but is not served)" : ""}`);
            }
          }
          // the pages are opened: say so now (the step's report is written after the tests below, with the server's log)
          progress.step("smoke", bad.length ? "failed" : "ok", Date.now() - started);
          // real user journeys and logged-in attacks (sandbox/journeys.mjs): only with the real database, before the brute-force
          // probe (its rate limiting would otherwise make journeys skip)
          let attacks = [];
          // checks.journeys === false: only the small compile-test samples (scripts/sample-project.ts), which are not complete sites
          if (db && needs("seed") && project.checks?.journeys !== false) {
            const t = Date.now();
            progress.step("journeys", "working");
            try {
              ({ journeys, attacks } = await runJourneys({ base: `http://127.0.0.1:${port}`, files: project.files, admin: { email: envWithDb.ADMIN_EMAIL, password: adminPassword }, sql: psqlRunner(db.url, baseEnv) }));
            } catch (e) {
              journeys = [{ id: "journeys", title: "User journeys ran", severity: "medium", status: "skip", evidence: String(e?.message || e).slice(0, 500) }];
            }
            const v = journeyVerdict(journeys);
            record("journeys", v.failing.length ? "failed" : "ok", Date.now() - t, v.failing.length ? v.failing.map((j) => `[${j.severity}] ${j.id}${j.route ? " " + j.route : ""}: ${j.title}. ${j.evidence ?? ""}`).join("\n") : `${v.passed} journeys passed, ${v.skipped} skipped, ${v.warnings.length} warning(s).`);
          } else skip("journeys", !db ? "no database" : project.checks?.journeys === false ? "turned off for this project (a compile-test sample, not a complete site)" : "seed failed");
          // a real browser using the site like a person (sandbox/browser.mjs). Before the probes, for the same reason as the journeys.
          if (db && needs("seed") && project.checks?.journeys !== false && project.checks?.browser !== false) {
            const t = Date.now();
            progress.step("browser", "working");
            try {
              // keep a minute for the probes and the report: the browser must never cost the whole check
              browser = await runBrowser({ base: `http://127.0.0.1:${port}`, files: project.files, sql: psqlRunner(db.url, baseEnv), budgetMs: Math.max(0, Math.min(90_000, deadline - Date.now() - 60_000)) });
            } catch (e) {
              browser = { available: true, shots: [], browser: [{ id: "browser", title: "Browser checks ran", severity: "medium", status: "skip", group: "browser", evidence: String(e?.message || e).slice(0, 500) }] };
            }
            if (!browser.available) skip("browser", browser.reason || "no browser in this sandbox");
            else {
              const v = journeyVerdict(browser.browser);
              const lines = v.failing.map((j) => `[${j.severity}] ${j.id}${j.route ? " " + j.route : ""}: ${j.title}. ${j.evidence ?? ""}`).join("\n");
              const summary = `${v.passed} browser checks passed, ${v.skipped} skipped, ${v.warnings.length} warning(s).`;
              if (v.failing.length && browserEnforced) record("browser", "failed", Date.now() - t, lines);
              else record("browser", "ok", Date.now() - t, v.failing.length ? `REPORT ONLY (BROWSER_ENFORCE=0): ${v.failing.length} failure(s) did not fail this check.\n${lines}\n${summary}` : summary);
            }
          } else skip("browser", !db ? "no database" : project.checks?.journeys === false || project.checks?.browser === false ? "turned off for this project (a compile-test sample, not a complete site)" : "seed failed");
          // real attacks against the running site (sandbox/probes.mjs)
          progress.step("security", "working");
          try {
            probes = [...attacks, ...(await runSecurityProbes({ base: `http://127.0.0.1:${port}`, files: project.files }))];
          } catch (e) {
            probes = [...attacks, { id: "probes", title: "Security probes ran", severity: "medium", status: "skip", evidence: String(e?.message || e) }];
          }
          await sleep(300); // let the server flush its error log
          const serverLog = log.split(/\r?\n/).filter((l) => /error|Error|ECONNREFUSED|P\d{4}|Cannot|undefined/.test(l)).slice(-25).join("\n");
          record("smoke", bad.length ? "failed" : "ok", Date.now() - started, bad.length ? `${bad.join("\n")}\n--- server log ---\n${serverLog}` : `${pages.length} routes opened, none crashed.`);
          // verdict of the probes: critical / high findings fail the check; medium / low are only reported
          const failing = probes.filter((p) => p.status === "fail" && (p.severity === "critical" || p.severity === "high"));
          const warn = probes.filter((p) => p.status === "fail" && !(p.severity === "critical" || p.severity === "high"));
          const passed = probes.filter((p) => p.status === "pass").length;
          const skipped = probes.filter((p) => p.status === "skip").length;
          record("security", failing.length ? "failed" : "ok", 0, failing.length ? failing.map((p) => `[${p.severity}] ${p.id}${p.route ? " " + p.route : ""}: ${p.title}. ${p.evidence ?? ""}`).join("\n") : `${passed} probes passed, ${skipped} skipped, ${warn.length} warning(s).`);
        }
      } finally {
        killTree(server);
      }
    } else {
      skip("smoke", "build or seed failed");
      skip("journeys", "build or seed failed");
      skip("browser", "build or seed failed");
      skip("security", "build or seed failed");
    }
  } finally {
    if (db) await db.stop().catch(() => {});
    if (!process.env.RUNNER_KEEP) {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: IS_WIN ? 10 : 0, retryDelay: 300 }); // Windows keeps files locked for a moment after a process ends
      } catch (e) {
        console.error("[runner] could not remove the temporary folder:", e.message); // the report matters more than the folder
      }
    }
  }

  const failed = steps.filter((s) => s.status === "failed");
  const skippedDb = steps.some((s) => s.name === "db-push" && s.status === "skipped" && /no PostgreSQL/.test(s.reason || ""));
  return { version: 1, ok: failed.length === 0, degraded: skippedDb, durationMs: Date.now() - t0, node: process.version, files: filePaths.length, steps, pages, security: { probes, audit }, journeys, browser: browser.browser, browserShots: browser.shots, browserCapable: browser.available, browserEnforced, ...(failed.length === 0 && browser.proof?.length ? { proofShots: browser.proof } : {}) };
}

// ---------------------------------------------------------------- main
const isMain = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  (async () => {
    let report;
    try {
      report = await verify(await readInput());
    } catch (e) {
      report = { version: 1, ok: false, degraded: false, durationMs: 0, node: process.version, files: 0, steps: [{ name: "runner", status: "failed", ms: 0, output: String(e?.stack || e).slice(0, 4000) }], pages: [], runnerError: true };
    }
    try {
      await writeOutput(report);
    } catch (e) {
      console.error("Could not write the report:", e.message);
      process.exit(3);
    }
    process.exit(0); // the report says whether the PROJECT is fine; exit 0 means "the runner itself worked"
  })();
}
