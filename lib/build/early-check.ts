// The early type check: right after the agents have written the code, and before the full sandbox check, the assembled project
// is type-checked here in the worker against the same packages a generated site installs, and each part with errors (database,
// backend, frontend) is repaired at once with small Fixer requests (lib/build/fixer.ts). A wrong import or Prisma field then costs
// seconds and one small request instead of a sandbox round of several minutes, so the full check should find few errors, or none.
//
//   the project (lib/project.ts) -> schema guard -> prisma generate --no-engine -> tsc --noEmit   (as the sandbox's typecheck step)
//
// It needs a package cache with the generated sites' pinned versions (npm run early-check:prepare, once per machine). Without it,
// or when anything goes wrong, the build simply goes on and the sandbox's first round does the type check, as before. A repair
// is only kept when the check after it found fewer errors (or got further); otherwise the code from before it stays.
//
// SAFETY: the code is AI-written and this runs in the worker, which holds the studio's keys. The schema passes the sandbox's guard
// and a stricter one before Prisma reads it (a Prisma generator RUNS a command); the tools get only a safe environment (never
// DATABASE_URL or the AI keys, see lib/sandbox/local.ts); nothing is written outside the work folder or into node_modules; and
// tsc only reads the code, it never runs it.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobAbortedError, type CallAI } from "@/lib/build/ai-call";
import { errorLines, parseStepErrors } from "@/lib/build/error-parser";
import { requestFix } from "@/lib/build/fixer";
import type { Parts } from "@/lib/build/fixes";
import type { BuildError } from "@/lib/build/verify-types";
import { parseFiles, type GenFile } from "@/lib/files";
import { assembleProject, fixerProtectedPaths, safeProjectPath } from "@/lib/project";
import { runnerEnv } from "@/lib/sandbox/local";
import { PINNED_VERSIONS } from "@/lib/scaffold";

const SCHEMA = "prisma/schema.prisma";
/** Where the work copy's Prisma client is generated, relative to the work folder (never the shared node_modules). */
const CLIENT_DIR = ".early/prisma-client";

/** The packages of the cache: exactly what a generated site installs (lib/scaffold.ts), so the check sees the same types. */
export const EARLY_CHECK_PACKAGES: Readonly<Record<string, string>> = { ...PINNED_VERSIONS };

/** The early check starts only when the build has at least this much time left: the full check needs most of it. */
export const EARLY_MIN_LEFT_MS = 12 * 60_000;
/** ... and asks the Fixer only while at least this much is left. */
export const EARLY_MIN_LEFT_FOR_FIX_MS = 10 * 60_000;
/** Passes over the parts; the second one only when the first one helped and errors are left. */
export const EARLY_PASSES = 2;
/** The order the parts are repaired in: the schema shapes every type, and the pages use the backend's helpers. */
export const EARLY_PART_ORDER = ["database", "backend", "frontend"] as const;
export type PartName = (typeof EARLY_PART_ORDER)[number];

export const DEFAULT_EARLY_MEMORY_MB = 1536;
const GENERATE_TIMEOUT_MS = 120_000;
const TSC_TIMEOUT_MS = 240_000;
const MAX_OUTPUT = 1_000_000;

export type EarlyCheckResult = {
  /** How far the check got: "schema" = the schema stopped it (guard or prisma generate), "types" = the type check ran. */
  stage: "schema" | "types";
  errors: BuildError[];
  ms: number;
};
/** One check of the assembled files. null = it cannot run here (no package cache, a tool crashed or was too slow). */
export type EarlyCheckFn = (files: GenFile[]) => Promise<EarlyCheckResult | null>;

export type EarlyCheckOutcome = {
  /** the parts to check in the sandbox: repaired where a repair helped, otherwise as they were written */
  parts: Parts;
  status: "passed" | "repaired" | "unchanged" | "skipped";
  /** errors of the first check and of the last one kept (null = no check ran) */
  before: number | null;
  after: number | null;
  /** files the kept repairs changed */
  changed: string[];
};

export type EarlyCheckDeps = {
  check: EarlyCheckFn;
  callAI: CallAI;
  emit: (event: Record<string, unknown>) => void;
  deadline: number;
  now?: () => number;
  log?: Pick<Console, "log" | "error">;
};

// ---------------------------------------------------------------- repairing part by part

/** Is `next` better than `prev`? Further (the schema passed and the type check ran) or, at the same stage, fewer errors. */
export function isBetter(next: EarlyCheckResult, prev: EarlyCheckResult): boolean {
  const rank = (r: EarlyCheckResult) => (r.stage === "types" ? 1 : 0);
  return rank(next) !== rank(prev) ? rank(next) > rank(prev) : next.errors.length < prev.errors.length;
}

/** Which part wrote each file (the backend wins a path both wrote, as in assembleProject); the schema is the database's. */
export function partOfFiles(parts: Parts): Map<string, PartName> {
  const owner = new Map<string, PartName>();
  for (const [blob, part, fallback] of [
    [parts.frontend, "frontend", "app/page.tsx"],
    [parts.backend, "backend", "app/api/route.ts"],
  ] as const) {
    for (const f of parseFiles(blob, fallback)) {
      const p = safeProjectPath(f.path);
      if (p) owner.set(p, part);
    }
  }
  owner.set(SCHEMA, "database");
  return owner;
}

/** The errors one part can repair: fixable, in a file that part wrote, and not in a file the platform owns. */
export function errorsOfPart(errors: BuildError[], part: PartName, owner: Map<string, PartName>, owned: Set<string>): BuildError[] {
  return errors.filter((e) => e.fixable && !!e.file && owner.get(e.file) === part && !owned.has(e.file));
}

/**
 * The early check of one build: check, repair each part with errors (database, backend, frontend) with small Fixer requests,
 * check again after each part and keep a repair only when it helped. Never breaks a build: when the check cannot run, the AI is
 * unavailable or anything else goes wrong, the build goes on with the best code proven so far. Only a lost job (JobAbortedError)
 * is passed on.
 */
export async function checkPartsEarly(input: { spec: string; parts: Parts; appName?: string }, deps: EarlyCheckDeps): Promise<EarlyCheckOutcome> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console;
  const t0 = now();
  const emit = (e: Record<string, unknown>) => deps.emit({ type: "early", ...e });
  const assemble = (p: Parts) => assembleProject({ spec: input.spec, qa: "", flow: "", ...p }, { appName: input.appName });
  const check = async (files: GenFile[]): Promise<EarlyCheckResult | null> => {
    try {
      return await deps.check(files);
    } catch (e) {
      log.error("EARLY CHECK FAILED:", e instanceof Error ? e.message : e);
      return null;
    }
  };
  const skip = (reason: string): EarlyCheckOutcome => {
    emit({ status: "skipped", reason });
    log.log("EARLY CHECK", JSON.stringify({ status: "skipped", reason }));
    return { parts: input.parts, status: "skipped", before: null, after: null, changed: [] };
  };
  const end = (status: EarlyCheckOutcome["status"], parts: Parts, before: number, after: number, changed: string[]): EarlyCheckOutcome => {
    const ms = now() - t0;
    // what is left for the full check, in the worker log
    if (after && best) log.log("EARLY ERRORS LEFT", JSON.stringify({ total: after, first: errorLines(best.errors) }));
    emit({ status: "done", before, after, changed: changed.length, ms });
    log.log("EARLY CHECK", JSON.stringify({ status, before, after, changed, seconds: Math.round(ms / 1000) }));
    return { parts, status, before, after, changed };
  };

  if (deps.deadline - now() < EARLY_MIN_LEFT_MS) return skip("not enough time left; the full check does the type check");
  emit({ status: "start" });
  let parts = input.parts;
  let project = assemble(parts);
  let best = await check(project.files);
  if (!best) return skip("the quick check could not run on this server; the full check does the type check");
  const before = best.errors.length;
  emit({ status: "result", round: 0, errors: before, stage: best.stage, ms: best.ms });
  if (before) log.log("EARLY ERRORS", JSON.stringify({ stage: best.stage, total: before, first: errorLines(best.errors) }));
  if (!before) return end("passed", parts, 0, 0, []);

  const changed: string[] = [];
  let rejected: { path: string; reason: string }[] = [];
  let round = 0;
  try {
    passes: for (let pass = 0; pass < EARLY_PASSES; pass++) {
      const atStart = best;
      for (const part of EARLY_PART_ORDER) {
        const own = errorsOfPart(best.errors, part, partOfFiles(parts), fixerProtectedPaths(project.appName, project.files));
        if (!own.length) continue;
        if (deps.deadline - now() < EARLY_MIN_LEFT_FOR_FIX_MS) {
          log.log("EARLY CHECK", JSON.stringify({ status: "stopped", reason: "the time is kept for the full check" }));
          break passes;
        }
        round++;
        emit({ status: "fixing", round, part, errors: own.length });
        const fix = await requestFix(deps.callAI, parts, { spec: input.spec, errors: own, files: project.files, attempt: pass, rejected }, project.appName, log);
        rejected = fix.rejected;
        if (!fix.applied.length) {
          emit({ status: "result", round, part, errors: best.errors.length, stage: best.stage, kept: false, ms: 0 });
          log.log("EARLY FIX", JSON.stringify({ round, part, errors: own.length, applied: [], rejected: fix.rejected.length }));
          continue;
        }
        const next = assemble(fix.parts);
        const res = await check(next.files);
        if (!res) {
          log.log("EARLY FIX", JSON.stringify({ round, part, applied: fix.applied, kept: false, reason: "the check could not run again" }));
          break passes;
        }
        const kept = isBetter(res, best);
        emit({ status: "result", round, part, errors: res.errors.length, stage: res.stage, kept, ms: res.ms });
        log.log("EARLY FIX", JSON.stringify({ round, part, before: best.errors.length, after: res.errors.length, kept, applied: fix.applied, rejected: fix.rejected.length }));
        if (!kept) continue; // the code from before this repair stays
        parts = fix.parts;
        project = next;
        best = res;
        for (const p of fix.applied) if (!changed.includes(p)) changed.push(p);
        if (!best.errors.length) break passes;
      }
      if (!isBetter(best, atStart)) break; // this pass did not help: the full check takes over
    }
  } catch (e) {
    if (e instanceof JobAbortedError) throw e;
    // the AI is unavailable, or something unexpected: the build goes on with what was proven so far
    log.error("EARLY CHECK STOPPED:", e instanceof Error ? e.message : e);
  }
  return end(changed.length ? "repaired" : "unchanged", parts, before, best.errors.length, changed);
}

// ---------------------------------------------------------------- the schema

/**
 * The sandbox's schema guard (schemaGuard in sandbox/runner.mjs; tests/early-check.test.ts keeps the two the same): `prisma generate`
 * RUNS whatever a generator names as its provider, so only the standard client, a PostgreSQL datasource that reads DATABASE_URL and
 * no output path are allowed. Problems are "prisma/schema.prisma:<line>: <message>", the format the error parser understands.
 */
export function schemaGuard(text: string): string[] {
  const problems: string[] = [];
  let block: string | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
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

export type SchemaPlan =
  /** safe to generate: the text with the work copy's output line, and the line number of that inserted line */
  | { kind: "ok"; text: string; insertedLine: number }
  /** the sandbox would refuse it too: these are the build's schema errors */
  | { kind: "refused"; problems: string[] }
  /** a layout the guard cannot vouch for (the sandbox may accept it): not generated here, the full check does it */
  | { kind: "unsafe" };

/** What the early check may do with a schema. Stricter than the sandbox's guard, because this runs in the worker. */
export function planSchema(text: string): SchemaPlan {
  const problems = text.trim() ? schemaGuard(text) : [`${SCHEMA}:1: the project has no prisma/schema.prisma.`];
  if (problems.length) return { kind: "refused", problems };
  const lines = text.split(/\r?\n/);
  const code = lines.map((l) => l.replace(/\/\/.*$/, ""));
  // exactly ONE generator, written "generator <name> {" on one line (two would write a client into the shared node_modules)
  const gens = code.map((l, i) => ({ l, i })).filter(({ l }) => /^\s*generator\b/.test(l));
  if (gens.length !== 1 || !/^\s*generator\s+\w+\s*\{\s*$/.test(gens[0].l)) return { kind: "unsafe" };
  if (code.some((l) => /^\s*datasource\b/.test(l) && !/^\s*datasource\s+\w+\s*\{\s*$/.test(l))) return { kind: "unsafe" };
  // every provider anywhere is one of the two allowed, there is no output path, and no schema folder (more .prisma files)
  if (code.some((l) => /^\s*provider\s*=/.test(l) && !/^\s*provider\s*=\s*"(prisma-client-js|postgresql)"\s*$/.test(l))) return { kind: "unsafe" };
  if (code.some((l) => /^\s*output\s*=/.test(l)) || /prismaSchemaFolder/.test(text)) return { kind: "unsafe" };
  const out = lines.slice();
  out.splice(gens[0].i + 1, 0, `  output = "../${CLIENT_DIR}"`);
  return { kind: "ok", text: out.join("\n"), insertedLine: gens[0].i + 2 };
}

/** Prisma's schema errors, with the line numbers of the build's own schema (the work copy has one line more). */
function schemaErrorsOf(output: string, insertedLine: number, paths: string[]): BuildError[] {
  const text = output.replace(/prisma\\schema\.prisma/g, SCHEMA);
  // only real schema errors with a line ("-->  prisma/schema.prisma:12"); anything else (a missing engine, the network) says
  // nothing about the code, so this server simply cannot check
  return parseStepErrors({ name: "prisma-validate", status: "failed", ms: 0, output: text }, paths)
    .filter((e) => e.fixable && e.file === SCHEMA && typeof e.line === "number" && e.line !== insertedLine)
    .map((e) => (e.line! > insertedLine ? { ...e, line: e.line! - 1 } : e));
}

// ---------------------------------------------------------------- the check itself

const CODE_FILE = /\.(tsx?|jsx?|mjs|cjs|json)$/;

/** The files the check writes: code, JSON and the schema. Never into node_modules or the check's own folders. */
export function checkableFiles(files: GenFile[]): GenFile[] {
  return files.filter((f) => {
    const p = safeProjectPath(f.path);
    if (!p || p !== f.path || /[:*?"<>|]/.test(p)) return false;
    if (p.split("/").some((seg) => seg === "node_modules" || seg === ".early")) return false;
    if (p === "tsconfig.early.json") return false;
    return p === SCHEMA || CODE_FILE.test(p);
  });
}

/** The tools' environment: the sandbox runner's safe subset (never the studio's database or AI keys) and a database URL that goes nowhere. */
function toolEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return {
    ...runnerEnv(env),
    DATABASE_URL: "postgresql://early:check@127.0.0.1:1/none",
    PRISMA_HIDE_UPDATE_MESSAGE: "1",
    CHECKPOINT_DISABLE: "1",
    PRISMA_GENERATE_SKIP_AUTOINSTALL: "1",
    NO_COLOR: "1",
  } as unknown as NodeJS.ProcessEnv;
}

type ToolRun = { code: number | null; output: string; timedOut: boolean; ms: number };

/** Runs a Node tool (prisma, tsc) as its own process; on a timeout the whole process tree is stopped. */
function runTool(args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<ToolRun> {
  const t0 = Date.now();
  const isWin = process.platform === "win32";
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const child = spawn(process.execPath, args, { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"], detached: !isWin, windowsHide: true });
    const take = (d: string) => {
      if (output.length < MAX_OUTPUT) output += d;
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const kill = () => {
      try {
        if (isWin) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => ((timedOut = true), kill()), opts.timeoutMs);
    child.on("error", (e) => (clearTimeout(timer), resolve({ code: 127, output: output + e.message, timedOut, ms: Date.now() - t0 })));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, output, timedOut, ms: Date.now() - t0 })));
  });
}

/** Writes one file inside the work folder (and nowhere else). */
function writeInside(root: string, rel: string, content: string): void {
  const abs = path.resolve(root, ...rel.split("/"));
  if (!abs.startsWith(root + path.sep)) throw new Error(`refused path ${rel}`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

export type TypeCheckOptions = {
  /** The package cache (npm run early-check:prepare): <dir>/node_modules holds the pinned packages; checks run in <dir>/work. */
  dir: string;
  memoryMb?: number;
  timeoutMs?: number;
  /** The worker's environment; only its safe subset reaches the tools. */
  env?: Record<string, string | undefined>;
};

/**
 * One check of an assembled project, as the sandbox's typecheck step does it: the schema guard, then `prisma generate --no-engine`
 * into the work folder, then `tsc --noEmit` with the project's own tsconfig (the Prisma client mapped to the work folder's copy).
 * null = this check could not run (a timeout, a crash, a missing tool, an unusual schema): the full check does it instead.
 */
export async function typeCheckProject(files: GenFile[], opts: TypeCheckOptions): Promise<EarlyCheckResult | null> {
  const t0 = Date.now();
  const modules = path.join(opts.dir, "node_modules");
  const work = path.join(path.resolve(opts.dir), "work", `c-${randomBytes(6).toString("hex")}`);
  const env = toolEnv(opts.env ?? process.env);
  try {
    const keep = checkableFiles(files);
    const paths = keep.map((f) => f.path);
    const plan = planSchema(keep.find((f) => f.path === SCHEMA)?.content ?? "");
    if (plan.kind === "unsafe") return null;
    if (plan.kind === "refused") return { stage: "schema", errors: parseStepErrors({ name: "prisma-validate", status: "failed", ms: 0, output: plan.problems.join("\n") }, paths), ms: Date.now() - t0 };
    const tsconfig = JSON.parse(keep.find((f) => f.path === "tsconfig.json")?.content ?? "null") as { compilerOptions?: { paths?: Record<string, string[]> } } | null;
    if (!tsconfig || typeof tsconfig !== "object") return null;

    fs.mkdirSync(work, { recursive: true });
    for (const f of keep) writeInside(work, f.path, f.path === SCHEMA ? plan.text : f.content);

    // 1. the Prisma client of THIS schema, into the work folder
    const gen = await runTool([path.join(modules, "prisma", "build", "index.js"), "generate", "--schema", SCHEMA, "--no-engine"], { cwd: work, env, timeoutMs: GENERATE_TIMEOUT_MS });
    if (gen.timedOut) return null;
    if (gen.code !== 0) {
      const errors = schemaErrorsOf(gen.output, plan.insertedLine, paths);
      return errors.length ? { stage: "schema", errors, ms: Date.now() - t0 } : null;
    }

    // 2. the type check with the project's own settings
    const early = {
      extends: "./tsconfig.json",
      compilerOptions: {
        incremental: false,
        // only the cache's types (a node_modules/@types further up, in the home folder for example, would change the result)
        typeRoots: ["../../node_modules/@types"],
        paths: { ...(tsconfig.compilerOptions?.paths ?? {}), "@prisma/client": [`./${CLIENT_DIR}`], ".prisma/client": [`./${CLIENT_DIR}`] },
      },
      exclude: ["node_modules", ".early"],
    };
    fs.writeFileSync(path.join(work, "tsconfig.early.json"), JSON.stringify(early));
    const memoryMb = Math.max(256, Math.round(opts.memoryMb ?? DEFAULT_EARLY_MEMORY_MB));
    const tsc = await runTool([`--max-old-space-size=${memoryMb}`, path.join(modules, "typescript", "bin", "tsc"), "--noEmit", "--pretty", "false", "--incremental", "false", "-p", "tsconfig.early.json"], { cwd: work, env, timeoutMs: opts.timeoutMs ?? TSC_TIMEOUT_MS });
    if (tsc.timedOut) return null;
    if (tsc.code === 0) return { stage: "types", errors: [], ms: Date.now() - t0 };
    const errors = parseStepErrors({ name: "typecheck", status: "failed", ms: tsc.ms, output: tsc.output }, paths).filter((e) => !!e.file && !/^(node_modules|\.early)\//.test(e.file));
    return errors.length ? { stage: "types", errors, ms: Date.now() - t0 } : null; // a crash (out of memory ...) is not an answer
  } catch {
    return null;
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}

// ---------------------------------------------------------------- the package cache

/**
 * The package cache: EARLY_CHECK_DIR, or ~/.build-core/early-check. It is outside the app, so the comment keeps Next's file
 * tracing from packing the whole project into the server bundle (this file is also reached from the inline worker of the web app).
 */
export function earlyCheckDir(env: Record<string, string | undefined> = process.env): string {
  return path.resolve(/*turbopackIgnore: true*/ env.EARLY_CHECK_DIR?.trim() || path.join(os.homedir(), ".build-core", "early-check"));
}

export type EarlyCheckStatus = { ready: true; dir: string } | { ready: false; dir: string; reason: string };

/** Whether this machine can run the early check: not switched off, and the cache has every pinned package at its exact version. */
export function earlyCheckStatus(env: Record<string, string | undefined> = process.env): EarlyCheckStatus {
  const dir = earlyCheckDir(env);
  if (/^(0|off|false|no)$/i.test((env.EARLY_CHECK ?? "").trim())) return { ready: false, dir, reason: "switched off (EARLY_CHECK=off)" };
  for (const [name, version] of Object.entries(EARLY_CHECK_PACKAGES)) {
    let found: unknown = null;
    try {
      found = (JSON.parse(fs.readFileSync(path.join(dir, "node_modules", ...name.split("/"), "package.json"), "utf8")) as { version?: unknown }).version;
    } catch {
      found = null;
    }
    if (typeof found !== "string") return { ready: false, dir, reason: `the package cache in ${dir} is not prepared (${name} is missing): run npm run early-check:prepare` };
    if (found !== version) return { ready: false, dir, reason: `the package cache has ${name} ${found}, but the projects use ${version}: run npm run early-check:prepare again` };
  }
  for (const tool of [["typescript", "bin", "tsc"], ["prisma", "build", "index.js"]]) {
    if (!fs.existsSync(path.join(dir, "node_modules", ...tool))) return { ready: false, dir, reason: `${tool.join("/")} is missing in the package cache: run npm run early-check:prepare again` };
  }
  return { ready: true, dir };
}

/** Work folders a stopped worker left behind (older than this) are removed when a worker starts. */
const STALE_WORK_MS = 60 * 60_000;

/**
 * The worker's early check, or null when this machine cannot run it (the reason is logged once). One check at a time per worker
 * process, so two builds never run two type checks (and their memory) at once.
 */
export function earlyCheckFromEnv(env: Record<string, string | undefined> = process.env, log: Pick<Console, "log"> = console): EarlyCheckFn | null {
  const status = earlyCheckStatus(env);
  if (!status.ready) {
    log.log("EARLY CHECK OFF:", status.reason);
    return null;
  }
  const memoryMb = Math.max(256, Number(env.EARLY_CHECK_MEMORY_MB) || DEFAULT_EARLY_MEMORY_MB);
  log.log("EARLY CHECK ON:", JSON.stringify({ dir: status.dir, memoryMb }));
  try {
    const work = path.join(status.dir, "work");
    for (const name of fs.existsSync(work) ? fs.readdirSync(work) : []) {
      const p = path.join(work, name);
      if (Date.now() - fs.statSync(p).mtimeMs > STALE_WORK_MS) fs.rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* an old work folder is only disk space */
  }
  let queue: Promise<unknown> = Promise.resolve();
  return (files) => {
    const run = queue.then(() => typeCheckProject(files, { dir: status.dir, memoryMb, env }));
    queue = run.catch(() => null);
    return run;
  };
}

/** The environment of `npm install` in the cache: the safe subset plus proxy settings, never npm's own settings of the studio. */
export function installEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const out: Record<string, string | undefined> = { ...runnerEnv(env) };
  for (const k of Object.keys(env)) if (/^(https?_proxy|no_proxy|node_extra_ca_certs)$/i.test(k)) out[k] = env[k];
  return out as unknown as NodeJS.ProcessEnv;
}
