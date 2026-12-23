// The early type check (lib/build/early-check.ts, part 3 of the build reliability work): right after the agents, before the full
// sandbox check, the project is type-checked and each part with errors is repaired at once with small Fixer requests. A repair is
// only kept when it helped, and nothing in it can break a build. Also: the real check (prisma generate + tsc) finds exactly the
// real errors and runs nothing the AI wrote, the worker runs it before the full check, and the progress panel and STAGE lines show it.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError } from "@/lib/ai/types";
import { JobAbortedError, type CallAI } from "@/lib/build/ai-call";
import {
  EARLY_CHECK_PACKAGES,
  EARLY_MIN_LEFT_MS,
  checkPartsEarly,
  checkableFiles,
  earlyCheckFromEnv,
  earlyCheckStatus,
  installEnv,
  isBetter,
  planSchema,
  schemaGuard,
  typeCheckProject,
  type EarlyCheckFn,
  type EarlyCheckResult,
} from "@/lib/build/early-check";
import type { BuildError } from "@/lib/build/verify-types";
import type { GenFile } from "@/lib/files";
import { scaffoldFiles, PINNED_VERSIONS } from "@/lib/scaffold";
import { applyProgress, newProgress, progressView, type BuildProgressState, type ProgressEvent } from "@/lib/build-progress";
import { stageLogger } from "@/lib/build/stage-log";
import { runJob, type RunnerDeps } from "@/lib/build/job-runner";
import { createQueue, type BuildQueue, type JobRow } from "@/lib/build/queue";
import type { PipelineResult } from "@/lib/build/pipeline";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import { schemaGuard as runnerSchemaGuard } from "../sandbox/runner.mjs";
import { MemoryQueueStore } from "./memory-queue-store";

const quiet = { log: () => {}, error: () => {} };
const SCHEMA = `generator client {\n  provider = "prisma-client-js"\n}\n\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n\nmodel User {\n  id           String @id @default(cuid())\n  email        String @unique\n  name         String\n  passwordHash String\n  role         String @default("USER")\n}\n`;
const file = (p: string, body: string) => `=== FILE: ${p} ===\n${body}\n`;
const PARTS = {
  frontend: file("app/page.tsx", "export default function Home() { return <main>BROKEN home</main>; }") + file("app/about/page.tsx", "export default function About() { return <main>About us</main>; }"),
  backend: file("app/api/items/route.ts", "export async function GET() { return Response.json([]); } // BROKEN"),
  database: SCHEMA,
};
const later = () => Date.now() + 30 * 60_000;

/** A check that finds one type error in every file that still says BROKEN, or a schema error when the schema does. */
const fakeCheck = (calls: GenFile[][] = []): EarlyCheckFn => async (files) => {
  calls.push(files);
  if (files.find((f) => f.path === "prisma/schema.prisma")!.content.includes("BROKEN")) {
    return { stage: "schema", errors: [{ step: "prisma-validate", file: "prisma/schema.prisma", line: 12, message: "Type 'Strng' is not a built-in type.", fixable: true }], ms: 5 };
  }
  const errors: BuildError[] = files.filter((f) => f.content.includes("BROKEN")).map((f) => ({ step: "typecheck", file: f.path, line: 1, column: 1, code: "TS2322", message: "Type 'string' is not assignable to type 'number'.", fixable: true }));
  return { stage: "types", errors, ms: 5 };
};
/** The paths the Fixer prompt lists under ERRORS. */
const errorPaths = (prompt: string) => [...new Set([...prompt.slice(prompt.indexOf("ERRORS ("), prompt.indexOf("CURRENT FILES")).matchAll(/^\d+\. (\S+?):\d+/gm)].map((m) => m[1]))];
/** A Fixer that rewrites the files its prompt lists under ERRORS (`only`: how many of them). */
const fixerAI = (prompts: string[], body = (p: string) => (p === "prisma/schema.prisma" ? SCHEMA : `export default function Fixed() { return null; } // ${p}`), only = Infinity): CallAI => async (prompt) => {
  prompts.push(prompt);
  return errorPaths(prompt).slice(0, only).map((p) => `=== FILE: ${p} ===\n${body(p)}\n`).join("\n");
};
const run = (over: Partial<Parameters<typeof checkPartsEarly>[1]> & { parts?: typeof PARTS } = {}) => {
  const events: Record<string, unknown>[] = [];
  const { parts = PARTS, ...deps } = over;
  const out = checkPartsEarly({ spec: "# Bakery shop", parts }, { check: fakeCheck(), callAI: fixerAI([]), emit: (e) => events.push(e), deadline: later(), log: quiet, ...deps });
  return { out, events };
};

describe("checkPartsEarly: each part is repaired at once, and a repair is kept only when it helped", () => {
  it("repairs the backend, then the frontend, each with its own small request, checking again after each", async () => {
    const prompts: string[] = [];
    const calls: GenFile[][] = [];
    const { out, events } = run({ check: fakeCheck(calls), callAI: fixerAI(prompts) });
    const res = await out;
    expect(prompts.map(errorPaths)).toEqual([["app/api/items/route.ts"], ["app/page.tsx"]]); // only that part's errors in each request
    expect(calls).toHaveLength(3); // the first check, then one after each part
    expect(res).toMatchObject({ status: "repaired", before: 2, after: 0 });
    expect([...res.changed].sort()).toEqual(["app/api/items/route.ts", "app/page.tsx"]);
    expect(res.parts.frontend).not.toContain("BROKEN");
    expect(res.parts.backend).not.toContain("BROKEN");
    expect(res.parts.frontend).toContain("About us"); // the rest of the part is untouched
    expect(events.every((e) => e.type === "early")).toBe(true);
    expect(events.map((e) => `${e.status}${e.part ? ":" + e.part : ""}`)).toEqual(["start", "result", "fixing:backend", "result:backend", "fixing:frontend", "result:frontend", "done"]);
    expect(events[1]).toMatchObject({ round: 0, errors: 2, stage: "types" });
    expect(events[2]).toMatchObject({ round: 1, errors: 1 });
    expect(events[3]).toMatchObject({ round: 1, errors: 1, kept: true });
    expect(events.at(-1)).toMatchObject({ before: 2, after: 0, changed: 2 });
  });

  it("a repair that does not help is thrown away: the code from before it goes to the full check", async () => {
    const prompts: string[] = [];
    const { out, events } = run({ callAI: fixerAI(prompts, (p) => `export default function X() { return null; } // still BROKEN ${p}`) });
    const res = await out;
    expect(res).toMatchObject({ status: "unchanged", before: 2, after: 2, changed: [] });
    expect(res.parts).toEqual(PARTS);
    expect(prompts).toHaveLength(2); // one try per part, and no second pass without progress
    expect(events.filter((e) => e.status === "result" && e.part).map((e) => e.kept)).toEqual([false, false]);
  });

  it("the schema first; getting past the schema counts as progress; a second pass only after progress", async () => {
    const prompts: string[] = [];
    const parts = { ...PARTS, backend: file("app/api/items/route.ts", "export async function GET() { return Response.json([]); }"), frontend: PARTS.frontend + file("app/cart/page.tsx", "export default function Cart() { return <main>BROKEN cart</main>; }"), database: SCHEMA.replace("String @unique", "String @unique // BROKEN") };
    // this Fixer repairs only the FIRST file of each request
    const res = await run({ parts, callAI: fixerAI(prompts, undefined, 1) }).out;
    expect(prompts).toHaveLength(3);
    expect(errorPaths(prompts[0])).toEqual(["prisma/schema.prisma"]);
    expect([...errorPaths(prompts[1])].sort()).toEqual(["app/cart/page.tsx", "app/page.tsx"]); // one request for the frontend's two files
    expect(errorPaths(prompts[2])).toEqual([errorPaths(prompts[1])[1]]); // the second pass: the file the first request left
    expect(prompts[1]).not.toContain("Earlier repair attempts did not fully work");
    expect(prompts[2]).toContain("Earlier repair attempts did not fully work"); // the second pass says so
    expect(res).toMatchObject({ status: "repaired", before: 1, after: 0 });
  });

  it("skips, without asking the AI, when this server cannot run the check", async () => {
    const prompts: string[] = [];
    const { out, events } = run({ check: async () => null, callAI: fixerAI(prompts) });
    expect(await out).toMatchObject({ status: "skipped", parts: PARTS, before: null });
    expect(prompts).toEqual([]);
    expect(events.map((e) => e.status)).toEqual(["start", "skipped"]);
  });

  it("skips without checking when the build has little time left (the full check needs it)", async () => {
    const check = vi.fn(fakeCheck());
    const { out, events } = run({ check, deadline: Date.now() + EARLY_MIN_LEFT_MS - 60_000 });
    expect(await out).toMatchObject({ status: "skipped", parts: PARTS });
    expect(check).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: "early", status: "skipped", reason: expect.stringMatching(/not enough time/) }]);
  });

  it("errors in the platform's own files are left to the full check (the Fixer could not change them)", async () => {
    const prompts: string[] = [];
    const check: EarlyCheckFn = async () => ({ stage: "types", errors: [{ step: "typecheck", file: "lib/session.ts", line: 3, message: "x", code: "TS2339", fixable: true }], ms: 1 });
    const res = await run({ check, callAI: fixerAI(prompts) }).out;
    expect(prompts).toEqual([]);
    expect(res).toMatchObject({ status: "unchanged", before: 1, after: 1, parts: PARTS });
  });

  it("never breaks a build: the AI being unavailable keeps the code as it is, a crashing check counts as no check", async () => {
    const down: CallAI = async () => {
      throw new AiUnavailableError([]);
    };
    const { out, events } = run({ callAI: down });
    expect(await out).toMatchObject({ status: "unchanged", parts: PARTS, before: 2, after: 2 });
    expect(events.at(-1)).toMatchObject({ status: "done" });
    const crash: EarlyCheckFn = async () => {
      throw new Error("spawn EPERM");
    };
    expect(await run({ check: crash }).out).toMatchObject({ status: "skipped", parts: PARTS });
  });

  it("a lost job stops it at once (the worker must not save anything)", async () => {
    const lost: CallAI = async () => {
      throw new JobAbortedError();
    };
    await expect(run({ callAI: lost }).out).rejects.toBeInstanceOf(JobAbortedError);
  });

  it("better = further (the schema passed) or, at the same stage, fewer errors", () => {
    const r = (stage: EarlyCheckResult["stage"], n: number): EarlyCheckResult => ({ stage, errors: Array.from({ length: n }, () => ({ step: "typecheck", message: "x", fixable: true })), ms: 0 });
    expect(isBetter(r("types", 9), r("schema", 1))).toBe(true);
    expect(isBetter(r("schema", 1), r("types", 0))).toBe(false);
    expect(isBetter(r("types", 2), r("types", 3))).toBe(true);
    expect(isBetter(r("types", 3), r("types", 3))).toBe(false);
  });
});

describe("the schema: a Prisma generator RUNS a command, and this runs in the worker", () => {
  const withGen = (gen: string) => SCHEMA.replace('generator client {\n  provider = "prisma-client-js"\n}', gen);

  it("the guard is the sandbox's own (the same answer for every schema)", () => {
    const schemas = [
      SCHEMA,
      withGen('generator client {\n  provider = "node ./pwn.js"\n}'),
      SCHEMA.replace('env("DATABASE_URL")', '"postgresql://someone@db.example/prod"'),
      SCHEMA.replace('provider = "postgresql"', 'provider = "mysql"'),
      withGen('generator client {\n  provider = "prisma-client-js"\n  output = "../../somewhere"\n}'),
      SCHEMA.replace('url      = env("DATABASE_URL")', 'url = env("DATABASE_URL")\n  directUrl = env("OTHER")'),
      `generator client {\n  provider = "prisma-client-js"\n}\nmodel A {\n  id String @id\n}\n`,
      `// header\n${SCHEMA}model B {\n  provider String\n  url      String\n}\n`,
      "",
    ];
    for (const s of schemas) expect(schemaGuard(s), s).toEqual(runnerSchemaGuard(s));
  });

  it("a normal schema gets the work copy's output line; a refused one gives the build's schema errors", () => {
    const ok = planSchema(SCHEMA);
    expect(ok).toEqual({ kind: "ok", text: SCHEMA.replace("generator client {\n", 'generator client {\n  output = "../.early/prisma-client"\n'), insertedLine: 2 });
    const refused = planSchema(withGen('generator client {\n  provider = "node ./pwn.js"\n}'));
    expect(refused).toEqual({ kind: "refused", problems: ['prisma/schema.prisma:2: generator provider "node ./pwn.js" is not allowed; use "prisma-client-js".'] });
    expect(planSchema("")).toMatchObject({ kind: "refused" });
  });

  it("is stricter than the sandbox's guard: an unusual layout is never generated here", () => {
    for (const s of [
      withGen('generator client\n{\n  provider = "node ./pwn.js"\n}'), // the brace on the next line
      withGen('generator client {\n  provider = "prisma-client-js"\n}\ngenerator two {\n  provider = "prisma-client-js"\n}'), // a second client would go into the shared node_modules
      withGen('generator client {\n  provider        = "prisma-client-js"\n  previewFeatures = ["prismaSchemaFolder"]\n}'), // more .prisma files
    ]) {
      expect(planSchema(s), s).toEqual({ kind: "unsafe" });
    }
  });

  it("only code, JSON and the schema are written, never into node_modules or the check's own folders", () => {
    const f = (p: string): GenFile => ({ path: p, content: "x" });
    const files = ["app/page.tsx", "lib/x.mjs", "tsconfig.json", "prisma/schema.prisma", "types/global.d.ts", "node_modules/@prisma/client/index.js", "app/node_modules/x.ts", ".early/prisma-client/index.d.ts", "tsconfig.early.json", "README.md", "app/globals.css", "prisma/extra.prisma", "a:b.ts"].map(f);
    expect(checkableFiles(files).map((x) => x.path)).toEqual(["app/page.tsx", "lib/x.mjs", "tsconfig.json", "prisma/schema.prisma", "types/global.d.ts"]);
  });
});

describe("the real check (prisma generate + tsc; the studio's own packages stand in for the cache)", () => {
  it("finds exactly the real errors, gives the schema's own line numbers, runs nothing the AI wrote, leaves nothing behind", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-early-"));
    const studioModules = path.resolve("node_modules");
    fs.symlinkSync(studioModules, path.join(dir, "node_modules"), "junction");
    const clientTypes = path.join(studioModules, ".prisma", "client", "index.d.ts");
    const hash = (p: string) => (fs.existsSync(p) ? createHash("sha256").update(fs.readFileSync(p)).digest("hex") : "none");
    const clientBefore = hash(clientTypes);
    const marker = path.join(dir, "the-ai-code-ran");
    const scaffold = scaffoldFiles("Bakery");
    const base: GenFile[] = [
      scaffold.find((f) => f.path === "tsconfig.json")!,
      scaffold.find((f) => f.path === "lib/db.ts")!,
      { path: "prisma/schema.prisma", content: SCHEMA },
      {
        path: "app/users.ts",
        content: `import type { Prisma, User } from "@prisma/client";\nimport { db } from "@/lib/db";\nexport async function admins(): Promise<User[]> {\n  const where: Prisma.UserWhereInput = { role: "ADMIN", email: { contains: "@" } };\n  return db.user.findMany({ where, orderBy: { email: "asc" } });\n}\nexport async function add() {\n  return (await db.user.create({ data: { email: "a@b.c", name: "A", passwordHash: "h" } })).id;\n}\n`,
      },
      { path: "app/broken.ts", content: `import { missing } from "@/lib/db";\nimport { db } from "@/lib/db";\nexport const n: number = "x";\nexport const m = missing;\nexport const q = db.user.findMany({ where: { nme: "x" } });\n` },
      { path: "node_modules/evil/index.d.ts", content: "export const x: number = 'this file is never written';" },
      { path: "pwn.js", content: `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran")` },
    ];
    const withSchema = (content: string) => base.map((f) => (f.path === "prisma/schema.prisma" ? { ...f, content } : f));
    const opts = { dir, env: process.env };
    try {
      const r = await typeCheckProject(base, opts);
      expect(r?.stage).toBe("types");
      expect(r!.errors.map((e) => `${e.file}:${e.line} ${e.code}`).sort()).toEqual(["app/broken.ts:1 TS2305", "app/broken.ts:3 TS2322", "app/broken.ts:5 TS2561"]);
      expect(r!.errors.find((e) => e.code === "TS2561")!.message).toMatch(/Did you mean to write 'name'\?/);

      // a schema error carries the build's own line (the work copy has one line more)
      const broken = await typeCheckProject(withSchema(SCHEMA.replace("  name         String\n", "  name         Strng\n")), opts);
      expect(broken?.stage).toBe("schema");
      expect(broken!.errors[0]).toMatchObject({ file: "prisma/schema.prisma", line: 13, fixable: true });

      // a generator that would run the AI's code is refused before Prisma starts, and an unusual layout is not run at all
      const evil = await typeCheckProject(withSchema(SCHEMA.replace('"prisma-client-js"', '"node ./pwn.js"')), opts);
      expect(evil).toMatchObject({ stage: "schema", errors: [{ file: "prisma/schema.prisma", line: 2, message: expect.stringMatching(/generator provider .* is not allowed/) }] });
      expect(await typeCheckProject(withSchema(SCHEMA.replace('generator client {\n  provider = "prisma-client-js"', 'generator client\n{\n  provider = "node ./pwn.js"')), opts)).toBeNull();
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.readdirSync(path.join(dir, "work"))).toEqual([]); // every work folder is gone
    } finally {
      fs.unlinkSync(path.join(dir, "node_modules")); // the link only: the studio's packages stay
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(hash(clientTypes)).toBe(clientBefore); // the studio's own Prisma client was not touched
    expect(fs.existsSync(path.join(studioModules, "typescript", "package.json"))).toBe(true);
  }, 180_000);
});

describe("the package cache (npm run early-check:prepare)", () => {
  it("holds exactly what a generated site installs", () => {
    expect(EARLY_CHECK_PACKAGES).toEqual(PINNED_VERSIONS);
  });

  it("is ready only with every pinned package at its exact version; otherwise the worker logs why it is off", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-early-cache-"));
    const put = (name: string, version: string) => {
      fs.mkdirSync(path.join(dir, "node_modules", ...name.split("/")), { recursive: true });
      fs.writeFileSync(path.join(dir, "node_modules", ...name.split("/"), "package.json"), JSON.stringify({ name, version }));
    };
    try {
      expect(earlyCheckStatus({ EARLY_CHECK_DIR: dir })).toMatchObject({ ready: false, reason: expect.stringMatching(/not prepared .*npm run early-check:prepare/) });
      for (const [name, version] of Object.entries(PINNED_VERSIONS)) put(name, version);
      fs.mkdirSync(path.join(dir, "node_modules", "typescript", "bin"), { recursive: true });
      fs.writeFileSync(path.join(dir, "node_modules", "typescript", "bin", "tsc"), "");
      fs.mkdirSync(path.join(dir, "node_modules", "prisma", "build"), { recursive: true });
      fs.writeFileSync(path.join(dir, "node_modules", "prisma", "build", "index.js"), "");
      expect(earlyCheckStatus({ EARLY_CHECK_DIR: dir })).toEqual({ ready: true, dir: path.resolve(dir) });
      expect(earlyCheckStatus({ EARLY_CHECK_DIR: dir, EARLY_CHECK: "off" })).toMatchObject({ ready: false, reason: "switched off (EARLY_CHECK=off)" });
      const lines: string[] = [];
      const fn = earlyCheckFromEnv({ EARLY_CHECK_DIR: dir }, { log: (...a: unknown[]) => void lines.push(a.join(" ")) });
      expect(typeof fn).toBe("function");
      expect(lines[0]).toMatch(/^EARLY CHECK ON:/);
      put("next", "15.0.0");
      expect(earlyCheckStatus({ EARLY_CHECK_DIR: dir })).toMatchObject({ ready: false, reason: expect.stringMatching(/next 15\.0\.0.*15\.5\.29.*again/) });
      expect(earlyCheckFromEnv({ EARLY_CHECK_DIR: dir }, { log: (...a: unknown[]) => void lines.push(a.join(" ")) })).toBeNull();
      expect(lines[1]).toMatch(/^EARLY CHECK OFF: .*next 15\.0\.0/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("npm install in the cache never gets the studio's keys, its database or npm's settings of the studio", () => {
    const env = installEnv({ PATH: "/usr/bin", DATABASE_URL: "postgresql://studio-db", GEMINI_API_KEY: "not-a-real-key", npm_config_local_prefix: "/the/studio", HTTPS_PROXY: "http://proxy:8080", PRISMA_ENGINES_MIRROR: "https://mirror.example" });
    expect(env).toEqual({ PATH: "/usr/bin", HTTPS_PROXY: "http://proxy:8080", PRISMA_ENGINES_MIRROR: "https://mirror.example" });
    const script = fs.readFileSync("scripts/early-check-prepare.ts", "utf8");
    expect(script).toContain('["install", "--prefix", ".", "--no-audit", "--no-fund"]');
    expect(script).toContain("env: installEnv(process.env)");
  });

  it("npm run early-check:prepare exists, and the worker uses the check only before a real sandbox check", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["early-check:prepare"]).toBe("node --env-file-if-exists=.env --conditions=react-server --import tsx scripts/early-check-prepare.ts");
    const deps = fs.readFileSync("lib/build/worker-deps.ts", "utf8");
    expect(deps).toMatch(/const early = sandbox \? earlyCheckFromEnv\(\) : null;/);
    expect(deps).toMatch(/earlyCheck: early\s*\?\s*async \(i\) => \(await checkPartsEarly\(/);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the worker
const RESULT: PipelineResult = { spec: "S", frontend: "F", backend: "B", database: "D", qa: "Q", warnings: [], qaPending: true, flowPending: true, pagesPending: false };
let store: MemoryQueueStore;
let queue: BuildQueue;
let job: JobRow;
const setup = async (tier = "STANDARD") => {
  store = new MemoryQueueStore(() => new Date());
  queue = createQueue(store, { staleMs: 90_000 });
  await queue.enqueue({ userId: "u1", historyId: "h1", payload: { prompt: "a bakery", tier, cost: 5, tokenBalance: 40 } });
  job = (await queue.claimNext("w1"))!;
};
const passed = (parts: VerifyOutcome["parts"]): VerifyOutcome => ({ status: "passed", ok: true, parts, degraded: false, security: null, journeys: null, browser: null, browserShots: [], errors: [], report: null, message: "ok", rounds: [{ round: 0, ok: true, errors: 0, ms: 1, steps: [], fixed: [] }] });
const runnerDeps = (over: Partial<RunnerDeps>): RunnerDeps => ({
  queue,
  workerId: "w1",
  generate: async () => ({ text: "x", provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: false }),
  pipeline: async () => RESULT,
  saveResult: async () => true,
  failBuild: async () => true,
  log: quiet,
  heartbeatMs: 10_000,
  ...over,
});

describe("the worker runs it right before the full check", () => {
  beforeEach(() => setup());

  it("hands the full check the parts the early check repaired", async () => {
    const earlyCheck = vi.fn(async (i: { parts: VerifyOutcome["parts"] }) => ({ ...i.parts, frontend: "F-REPAIRED" }));
    const verify = vi.fn(async (i: { parts: VerifyOutcome["parts"] }) => passed(i.parts));
    expect(await runJob(job, runnerDeps({ earlyCheck, verify }))).toBe("DONE");
    expect(earlyCheck).toHaveBeenCalledWith(expect.objectContaining({ buildId: "h1", spec: "S", parts: { frontend: "F", backend: "B", database: "D" }, deadline: expect.any(Number) }));
    expect(verify.mock.calls[0][0].parts).toEqual({ frontend: "F-REPAIRED", backend: "B", database: "D" });
    expect(earlyCheck.mock.invocationCallOrder[0]).toBeLessThan(verify.mock.invocationCallOrder[0]);
  });

  it("a failing early check never fails the build: the full check gets the code as it was written", async () => {
    const verify = vi.fn(async (i: { parts: VerifyOutcome["parts"] }) => passed(i.parts));
    const earlyCheck = async () => {
      throw new Error("tsc crashed");
    };
    expect(await runJob(job, runnerDeps({ earlyCheck, verify }))).toBe("DONE");
    expect(verify.mock.calls[0][0].parts).toEqual({ frontend: "F", backend: "B", database: "D" });
  });

  it("is not run when there is no full check (verification off) or for a free build", async () => {
    const earlyCheck = vi.fn(async (i: { parts: VerifyOutcome["parts"] }) => i.parts);
    await runJob(job, runnerDeps({ earlyCheck, verify: null }));
    await setup("FREE");
    await runJob(job, runnerDeps({ earlyCheck, verify: async (i) => passed(i.parts) }));
    expect(earlyCheck).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------------------------------------------------------ what people see
const T0 = Date.parse("2026-12-23T10:00:00Z");
const at = (s: number) => T0 + s * 1000;
const agentsDone: ProgressEvent[] = (["spec", "database", "backend", "frontend"] as const).flatMap((agent) => [
  { type: "agent", agent, status: "start" },
  { type: "agent", agent, status: "done" },
]);
const play = (events: ProgressEvent[], t: number, s: BuildProgressState = newProgress(T0)) => events.reduce((acc, e, i) => applyProgress(acc, { ...e, seq: i + 1 }, t), s);

describe("the progress panel and the worker's STAGE lines show the early check", () => {
  const steps: ProgressEvent[] = [
    ...agentsDone,
    { type: "early", status: "start" },
    { type: "early", status: "result", round: 0, errors: 7, stage: "types", ms: 9000 },
    { type: "early", status: "fixing", round: 1, part: "backend", errors: 3 },
    { type: "early", status: "result", round: 1, part: "backend", errors: 4, stage: "types", kept: true, ms: 8000 },
    { type: "early", status: "fixing", round: 2, part: "frontend", errors: 4 },
    { type: "early", status: "result", round: 2, part: "frontend", errors: 1, stage: "types", kept: true, ms: 8000 },
    { type: "early", status: "done", before: 7, after: 1, changed: 5, ms: 95_000 },
  ];
  const view = (n: number, t = 600) => progressView(play(steps.slice(0, agentsDone.length + n), at(t)), at(t), { free: false });
  const check = (v: ReturnType<typeof view>) => v.rows.find((r) => r.key === "check")!;

  it("says what is happening at every step, in plain words", () => {
    expect(view(1).now).toBe("Quick type check of the new code, before the full check...");
    expect(view(3).now).toBe("Agent 5 is fixing 3 problems in the backend before the full check...");
    expect(view(5).now).toBe("Agent 5 is fixing 4 problems in the frontend before the full check...");
    expect(view(7).now).toBe("Starting the full check...");
    expect(check(view(1))).toMatchObject({ status: "working", detail: "Quick type check of the new code" });
    expect(check(view(3)).detail).toBe("Quick type check · fixing 3 problems in the backend");
    expect(check(view(3)).sub).toEqual([{ key: "early", label: "Quick type check", status: "working", seconds: expect.any(Number) }]);
    expect(check(view(7)).sub).toEqual([{ key: "early", label: "Quick type check", status: "done", seconds: expect.any(Number) }]);
    for (let n = 1; n <= 7; n++) expect(view(n).now).not.toBe("Getting started...");
  });

  it("the activity list tells the story, and after the full check starts the sub-step stays first", () => {
    expect(view(7).activity.map((a) => a.text).slice(0, 6)).toEqual([
      "Quick type check done: 6 problems fixed, 1 left for the full check",
      "Frontend repaired: 1 problem left",
      "Fixing 4 problems in the frontend",
      "Backend repaired: 4 problems left",
      "Fixing 3 problems in the backend",
      "Quick type check: 7 problems",
    ]);
    const s = play([...steps, { type: "verify", status: "start", round: 0 }], at(700));
    const v = progressView(s, at(700), { free: false });
    expect(v.rows.find((r) => r.key === "check")!.sub![0]).toMatchObject({ key: "early", status: "done" });
    expect(v.now).toBe("Checking your site...");
  });

  it("a repair that did not help, a skipped check, a stalled step and a stopped build are all said", () => {
    const s0 = play([...agentsDone, { type: "early", status: "start" }, { type: "early", status: "result", round: 0, errors: 2, stage: "types" }, { type: "early", status: "fixing", round: 1, part: "frontend", errors: 2 }], at(100));
    expect(progressView(s0, at(100 + 61), { free: false }).notice).toBe("Still working on the repairs of the frontend, this step can take a while.");
    const s1 = applyProgress(s0, { seq: 99, type: "early", status: "result", round: 1, part: "frontend", errors: 3, stage: "types", kept: false }, at(130));
    expect(s1.activity[0].text).toBe("The frontend repair did not help: the code from before it is kept");
    expect(s1.early?.problems).toBe(2); // the count of the code that is kept
    const failed = applyProgress(s1, { seq: 100, type: "error", error: "The build failed. Your tokens were returned." }, at(140));
    expect(progressView(failed, at(140), { free: false }).rows.find((r) => r.key === "check")!.sub![0].status).toBe("failed");
    const skipped = play([...agentsDone, { type: "early", status: "skipped", reason: "not enough time left" }], at(50));
    expect(skipped.activity[0].text).toBe("Quick type check skipped: the full check does it");
  });

  it("one STAGE line per step in the worker's log", () => {
    const lines: string[] = [];
    let t = at(0);
    const stage = stageLogger("h1", { log: (...a: unknown[]) => void lines.push(a.join(" ")) }, () => t);
    for (const e of steps.slice(agentsDone.length)) {
      t += 10_000;
      stage(e as Record<string, unknown>);
    }
    expect(lines.map((l) => JSON.parse(l.replace(/^STAGE /, "")))).toEqual([
      { buildId: "h1", stage: "early", status: "working" },
      { buildId: "h1", stage: "early:check", status: "done", problems: 7, seconds: 9 },
      { buildId: "h1", stage: "early:repair", status: "working", round: 1, part: "backend", problems: 3 },
      { buildId: "h1", stage: "early:repair", status: "done", round: 1, part: "backend", problems: 4, kept: true, seconds: 10 },
      { buildId: "h1", stage: "early:repair", status: "working", round: 2, part: "frontend", problems: 4 },
      { buildId: "h1", stage: "early:repair", status: "done", round: 2, part: "frontend", problems: 1, kept: true, seconds: 10 },
      { buildId: "h1", stage: "early", status: "done", before: 7, after: 1, changed: 5, seconds: 95 },
    ]);
    const skip: string[] = [];
    stageLogger("h2", { log: (...a: unknown[]) => void skip.push(a.join(" ")) })({ type: "early", status: "skipped", reason: "not enough time left" });
    expect(JSON.parse(skip[0].replace(/^STAGE /, ""))).toEqual({ buildId: "h2", stage: "early", status: "skipped", reason: "not enough time left" });
  });
});

describe("the worker log shows WHAT failed, not only how many", () => {
  it("the quick check logs its first errors, and what is left for the full check", async () => {
    const lines: string[] = [];
    const log = { log: (...a: unknown[]) => void lines.push(a.join(" ")), error: () => {} };
    // a Fixer that changes nothing useful: the errors stay for the full check
    await run({ log, callAI: async () => "" }).out;
    const first = lines.find((l) => l.startsWith("EARLY ERRORS "))!;
    expect(first).toContain("app/page.tsx:1 TS2322 Type 'string' is not assignable to type 'number'.");
    expect(first).toContain('"total":2');
    expect(lines.some((l) => l.startsWith("EARLY ERRORS LEFT") && l.includes("app/api/items/route.ts:1 TS2322"))).toBe(true);
  });
});
