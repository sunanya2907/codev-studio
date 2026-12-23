// LOCAL harness: runs the real journey tester (sandbox/journeys.mjs) against the reference shop and its flawed variants, each
// built as a real Next.js production app on a real PostgreSQL database, on a machine where Prisma's native engine cannot be
// downloaded. Only the database DRIVER is swapped: lib/db.ts uses Prisma's WebAssembly engine (shipped inside @prisma/client)
// through @prisma/adapter-pg, and the tables are created from the project's own schema.prisma. Every route, the session and
// security helpers, the middleware and `next build` / `next start` are the project as generated.
// The production path is the sandbox image (native engine, `prisma db push`, the scaffold's seed): CI job "sandbox-image".
//
//   JOURNEY_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
//   node --conditions=react-server --import tsx scripts/journey-local.ts prepare
//   ... scripts/journey-local.ts build shop shop-idor ...        (optional: builds only, several may run at the same time)
//   ... scripts/journey-local.ts run shop shop-idor ...          (prints one JSON line per variant)
//
// Works on Linux, macOS and Windows. JOURNEY_WORKDIR = folder for the builds (default: a folder in the system's temp folder).
// JOURNEY_MODE=browser runs the real-browser checks (sandbox/browser.mjs) instead of the HTTP journeys. They need playwright-core and
// its Chromium outside of this repository: RUNNER_PLAYWRIGHT = a folder with node_modules/playwright-core, RUNNER_BROWSERS_PATH =
// where its Chromium was downloaded.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { shopProject, type ShopVariant } from "./shop-project";
import { parsePrismaSchema, runJourneys, journeyVerdict } from "../sandbox/journeys.mjs";
import { findPgBin, psqlRunner } from "../sandbox/runner.mjs";
import { runBrowser } from "../sandbox/browser.mjs";

type Field = { name: string; type: string; list: boolean; optional: boolean; id: boolean; unique: boolean; autoincrement: boolean; isRelation: boolean; dbName: string; relationFields: string[] | null; relationRefs: string[] | null; attrs: string };
type Model = { name: string; dbName: string; fields: Field[]; idFields: string[]; uniques: string[][] };

const IS_WIN = process.platform === "win32";
const ROOT = path.resolve(process.env.JOURNEY_WORKDIR || path.join(os.tmpdir(), "bc-journeys"));
const BASE0 = path.join(ROOT, "base");
const ADMIN_URL = process.env.JOURNEY_DATABASE_URL || "";
const STUB = path.join(ROOT, "stub-engine");

type Env = Record<string, string>;
const withEnv = (env: Env) => ({ ...process.env, ...env }) as NodeJS.ProcessEnv;
const sh = (cmd: string, args: string[], cwd: string, env: Env = {}, timeout = 600_000) => {
  // Windows: npm and npx are .cmd files and need a shell; nothing else may get one (spaces and quotes would break)
  const r = spawnSync(cmd, args, { cwd, env: withEnv(env), encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, shell: IS_WIN && /^(npm|npx)$/.test(cmd) });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}):\n${(r.stdout + r.stderr).slice(-3000)}`);
  return r.stdout;
};
const stubEnv = (): Env => {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(STUB + ".so.node", "");
  fs.writeFileSync(STUB, "");
  fs.chmodSync(STUB, 0o755);
  return { PRISMA_QUERY_ENGINE_LIBRARY: STUB + ".so.node", PRISMA_SCHEMA_ENGINE_BINARY: STUB, PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING: "1", DATABASE_URL: "postgresql://x" };
};
const write = (dir: string, files: { path: string; content: string }[]) => {
  for (const f of files) {
    const p = path.join(dir, f.path);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f.content);
  }
};

// ---------------------------------------------------------------- tables from schema.prisma (what `prisma db push` would do)
const PG: Record<string, string> = { String: "text", Int: "integer", BigInt: "bigint", Float: "double precision", Decimal: "decimal(65,30)", Boolean: "boolean", DateTime: "timestamp(3)", Json: "jsonb", Bytes: "bytea" };
export function ddl(schemaText: string): string[] {
  const { models, enums } = parsePrismaSchema(schemaText) as { models: Record<string, Model>; enums: Record<string, string[]> };
  const q = (s: string) => `"${s}"`;
  const out: string[] = [];
  for (const [name, values] of Object.entries(enums)) out.push(`CREATE TYPE ${q(name)} AS ENUM (${values.map((v) => `'${v}'`).join(", ")})`);
  const fks: string[] = [];
  for (const m of Object.values(models)) {
    const cols: string[] = [];
    for (const f of m.fields) {
      if (f.isRelation) {
        if (f.relationFields && f.relationRefs) {
          const target = models[f.type];
          const col = (model: Model, n: string) => model.fields.find((x) => x.name === n)?.dbName ?? n;
          const onDelete = /onDelete:\s*(\w+)/.exec(f.attrs)?.[1] ?? (f.optional ? "SetNull" : "Restrict");
          const action = { Cascade: "CASCADE", SetNull: "SET NULL", Restrict: "RESTRICT", NoAction: "NO ACTION", SetDefault: "SET DEFAULT" }[onDelete] ?? "RESTRICT";
          fks.push(`ALTER TABLE ${q(m.dbName)} ADD FOREIGN KEY (${f.relationFields.map((n) => q(col(m, n))).join(", ")}) REFERENCES ${q(target.dbName)} (${f.relationRefs.map((n) => q(col(target, n))).join(", ")}) ON DELETE ${action} ON UPDATE CASCADE`);
        }
        continue;
      }
      let type = f.autoincrement ? (f.type === "BigInt" ? "bigserial" : "serial") : enums[f.type] ? q(f.type) : PG[f.type];
      if (!type) throw new Error(`unsupported type ${f.type}`);
      if (f.list) type += "[]";
      let def = "";
      const d = /@default\((.*)\)\s*(?:@|$)/.exec(f.attrs + " @")?.[1]?.trim();
      if (d && !f.autoincrement) {
        if (/^now\(\)$/.test(d)) def = " DEFAULT CURRENT_TIMESTAMP";
        else if (/^"/.test(d)) def = ` DEFAULT '${d.slice(1, -1).replace(/'/g, "''")}'`;
        else if (/^(true|false|-?\d+(\.\d+)?)$/.test(d)) def = ` DEFAULT ${d}`;
        else if (enums[f.type]?.includes(d)) def = ` DEFAULT '${d}'`;
      }
      cols.push(`${q(f.dbName)} ${type}${f.optional ? "" : " NOT NULL"}${def}`);
      if (f.unique) out.push(`__UNIQUE__CREATE UNIQUE INDEX ON ${q(m.dbName)} (${q(f.dbName)})`);
    }
    const ids = m.idFields.map((n) => q(m.fields.find((x) => x.name === n)!.dbName));
    out.push(`CREATE TABLE ${q(m.dbName)} (${cols.join(", ")}, PRIMARY KEY (${ids.join(", ")}))`);
    for (const u of m.uniques) out.push(`__UNIQUE__CREATE UNIQUE INDEX ON ${q(m.dbName)} (${u.map((n) => q(m.fields.find((x) => x.name === n)!.dbName)).join(", ")})`);
  }
  const uniques = out.filter((s) => s.startsWith("__UNIQUE__")).map((s) => s.slice(10));
  return [...out.filter((s) => !s.startsWith("__UNIQUE__")), ...uniques, ...fks];
}

const LOCAL_DB = `// LOCAL TEST HARNESS ONLY (scripts/journey-local.ts): Prisma's WebAssembly engine through the pg driver adapter.
// @ts-nocheck
import type { PrismaClient as Client } from "@prisma/client";
import { PrismaClient } from "@prisma/client/wasm";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
const g = globalThis as unknown as { __db?: Client };
export const db: Client = g.__db ?? new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 })) });
g.__db = db;
`;
const LOADER = `import fs from "node:fs";
const mod = await WebAssembly.compile(fs.readFileSync(new URL("./query_engine_bg.wasm", import.meta.url)));
export default Promise.resolve({ default: mod });
`;

/** Runs statements that return nothing (CREATE ..., DROP ...): psqlRunner only takes queries that return rows. */
function execSql(url: string, statements: string) {
  const bin = findPgBin();
  return sh(bin ? path.join(bin, IS_WIN ? "psql.exe" : "psql") : "psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", url, "-c", statements], ROOT);
}

// ---------------------------------------------------------------- prepare: one shared install for every variant
/**
 * The shared install of a variant's packages and Prisma client. Variants with the reference schema share BASE; a variant with its
 * own schema ("shop-other-design" has a Prisma enum) gets its own folder, because the Prisma client is generated from the schema.
 */
export function prepare(variant: ShopVariant = "shop") {
  const files = shopProject(variant).files.filter((f) => f.path === "package.json" || f.path === "prisma/schema.prisma");
  const reference = shopProject("shop").files.find((f) => f.path === "prisma/schema.prisma")!.content;
  const schema0 = files.find((f) => f.path === "prisma/schema.prisma")!.content;
  const BASE = schema0 === reference ? BASE0 : path.join(ROOT, "base-" + createHash("sha256").update(schema0).digest("hex").slice(0, 10));
  const stamp = createHash("sha256").update(JSON.stringify(files) + LOADER + process.version).digest("hex");
  const stampFile = path.join(BASE, ".bc-prepared");
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp) return BASE; // same packages and schema as last time
  fs.mkdirSync(BASE, { recursive: true });
  write(BASE, files);
  const env = stubEnv();
  sh("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error"], BASE, env);
  sh("npm", ["install", "--no-save", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error", "@prisma/adapter-pg@5.22.0", "pg@8.13.1"], BASE, env);
  const schema = fs.readFileSync(path.join(BASE, "prisma/schema.prisma"), "utf8").replace(/provider\s*=\s*"prisma-client-js"/, 'provider = "prisma-client-js"\n  previewFeatures = ["driverAdapters"]');
  fs.writeFileSync(path.join(BASE, "prisma/wasm.prisma"), schema);
  sh("npx", ["--no-install", "prisma", "generate", "--schema", "prisma/wasm.prisma"], BASE, env);
  fs.writeFileSync(path.join(BASE, "node_modules/.prisma/client/wasm-worker-loader.mjs"), LOADER);
  fs.writeFileSync(stampFile, stamp);
  return BASE;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

const siteEnv = (databaseUrl: string): Env => ({ NODE_ENV: "production", DATABASE_URL: databaseUrl, SESSION_SECRET: randomBytes(24).toString("hex"), ADMIN_EMAIL: "admin@example.com", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_APP_URL: "http://localhost:3000" });

/** `next build` of one variant. The same project built here before is kept, so a second run takes seconds. Needs no database. */
export async function buildVariant(variant: ShopVariant, files = shopProject(variant).files): Promise<{ dir: string; buildMs: number }> {
  const dir = path.join(ROOT, variant);
  // the shipped tests and documents are no part of the built site: they are always written, but do not cause a new build
  const isExtra = (f: { path: string }) => /^tests\/|\.md$/.test(f.path);
  const stamp = createHash("sha256").update(JSON.stringify(files.filter((f) => !isExtra(f))) + LOCAL_DB).digest("hex");
  const stampFile = path.join(dir, ".bc-built");
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp) {
    write(dir, files.filter(isExtra));
    return { dir, buildMs: 0 };
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  fs.mkdirSync(dir, { recursive: true });
  write(dir, files);
  fs.symlinkSync(path.join(prepare(variant), "node_modules"), path.join(dir, "node_modules"), "junction"); // a junction needs no admin rights on Windows
  fs.writeFileSync(path.join(dir, "lib/db.ts"), LOCAL_DB);
  const t = Date.now();
  sh("npx", ["--no-install", "next", "build"], dir, siteEnv("postgresql://u:p@127.0.0.1:1/none"), 600_000);
  fs.writeFileSync(stampFile, stamp);
  return { dir, buildMs: Date.now() - t };
}

// ---------------------------------------------------------------- run one variant
export async function runVariant(variant: ShopVariant, opts: { keepDb?: boolean; mode?: "journeys" | "browser" } = {}) {
  const mode = opts.mode ?? (process.env.JOURNEY_MODE === "browser" ? "browser" : "journeys");
  if (!ADMIN_URL) throw new Error("Set JOURNEY_DATABASE_URL to a PostgreSQL server where databases can be created.");
  const t0 = Date.now();
  const project = shopProject(variant);
  const { dir, buildMs } = await buildVariant(variant, project.files);

  // database
  const dbName = `j_${variant.replace(/-/g, "_")}_${randomBytes(3).toString("hex")}`;
  const adminSql = psqlRunner(ADMIN_URL, process.env);
  await adminSql(`SELECT 1 AS ok`);
  execSql(ADMIN_URL, `CREATE DATABASE ${dbName}`);
  const url = ADMIN_URL.replace(/\/[^/?]+(\?.*)?$/, `/${dbName}`);
  const schemaText = project.files.find((f) => f.path === "prisma/schema.prisma")!.content;
  execSql(url, ddl(schemaText).join(";\n"));

  // seed: the admin account, exactly like the scaffold's seed (bcrypt, role ADMIN)
  const adminPassword = "Verify-" + randomBytes(6).toString("hex");
  const bcrypt = (await import(pathToFileURL(path.join(prepare(variant), "node_modules/bcryptjs/index.js")).href)).default as { hash: (p: string, r: number) => Promise<string> };
  const hash = await bcrypt.hash(adminPassword, 12);
  const sql = psqlRunner(url, process.env);
  await sql(`INSERT INTO "User" (id, email, name, "passwordHash", role, "updatedAt") VALUES ('admin0001', 'admin@example.com', 'Admin', '${hash}', 'ADMIN', now()) RETURNING id`);

  const env = siteEnv(url);
  const port = await freePort();
  const server = spawn("npx", ["--no-install", "next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: dir, env: withEnv({ ...env, PORT: String(port) }), detached: !IS_WIN, shell: IS_WIN, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout!.on("data", (d) => (log = (log + d).slice(-30_000)));
  server.stderr!.on("data", (d) => (log = (log + d).slice(-30_000)));
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(base + "/api/settings")).status) break;
      } catch {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const tj = Date.now();
    if (process.env.JOURNEY_MODE === "project") {
      // what the site's owner runs: the project's own "npm run test:journeys" (tests/run-journeys.mjs + the shipped tests/journeys.mjs)
      const r = spawnSync("npm", ["run", "--silent", "test:journeys"], { cwd: dir, encoding: "utf8", timeout: 300_000, shell: IS_WIN, env: withEnv({ BASE_URL: base, ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: adminPassword, DATABASE_URL: url }) });
      const out = (r.stdout || "") + (r.stderr || "");
      const failingLines = out.split(/\r?\n/).filter((l) => /^FAIL/.test(l));
      const skipLines = out.split(/\r?\n/).filter((l) => /^skip/.test(l));
      return { variant, buildMs, journeyMs: Date.now() - tj, totalMs: Date.now() - t0, failing: failingLines, warnings: [] as string[], skipped: skipLines, passed: Number(/(\d+) passed/.exec(out)?.[1] ?? 0), results: [] as unknown[], serverErrors: [] as string[], project: { exitCode: r.status, summary: out.trim().split(/\r?\n/).pop() } };
    }
    if (mode === "browser") {
      const r = await runBrowser({ base, files: project.files, sql });
      if (!r.available) throw new Error(`${r.reason}: set RUNNER_PLAYWRIGHT and RUNNER_BROWSERS_PATH (see README.md)`);
      const failed = r.browser.filter((c) => c.status === "fail");
      return {
        variant,
        buildMs,
        journeyMs: Date.now() - tj,
        totalMs: Date.now() - t0,
        // every failure, also the medium ones: a flawed variant must fail exactly its own check
        failing: failed.map((c) => c.id),
        warnings: failed.filter((c) => c.severity !== "high" && c.severity !== "critical").map((c) => c.id),
        skipped: r.browser.filter((c) => c.status === "skip").map((c) => `${c.id}: ${c.evidence}`),
        passed: r.browser.filter((c) => c.status === "pass").length,
        results: r.browser,
        shots: r.shots,
        serverErrors: log.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(-15),
      };
    }
    const { journeys, attacks } = await runJourneys({ base, files: project.files, admin: { email: "admin@example.com", password: adminPassword }, sql });
    const all = [...journeys, ...attacks];
    const verdict = journeyVerdict(all);
    return {
      variant,
      buildMs,
      journeyMs: Date.now() - tj,
      totalMs: Date.now() - t0,
      failing: verdict.failing.map((j: { id: string }) => j.id),
      warnings: verdict.warnings.map((j: { id: string }) => j.id),
      skipped: all.filter((j) => j.status === "skip").map((j) => `${j.id}: ${j.evidence}`),
      passed: verdict.passed,
      results: all,
      serverErrors: log.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(-15),
    };
  } finally {
    try {
      if (IS_WIN) spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
      else process.kill(-server.pid!, "SIGKILL");
    } catch {
      /* gone */
    }
    if (!opts.keepDb) {
      try {
        execSql(ADMIN_URL, `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      } catch (e) {
        console.error(`could not drop ${dbName}:`, (e as Error).message);
      }
    }
  }
}

if (process.argv[1]?.endsWith("journey-local.ts")) {
  const [cmd, ...rest] = process.argv.slice(2);
  (async () => {
    if (cmd === "prepare") console.log("prepared", prepare());
    else if (cmd === "build") for (const v of rest as ShopVariant[]) console.log(v, (await buildVariant(v)).buildMs, "ms");
    else if (cmd === "run") {
      for (const v of rest as ShopVariant[]) {
        const r = await runVariant(v);
        console.log(JSON.stringify({ ...r, results: undefined, shots: undefined }));
        if (process.env.JOURNEY_OUT) fs.writeFileSync(path.join(process.env.JOURNEY_OUT, `${v}.json`), JSON.stringify(r, null, 2));
      }
    } else console.log("Usage: journey-local.ts prepare | build <variant...> | run <variant...>");
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
