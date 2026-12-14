import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AiUnavailableError } from "@/lib/ai/types";
import type { CallAI } from "@/lib/build/ai-call";
import { failureReport, verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import { SandboxError, type RunnerReport, type Sandbox, type VerifyInput } from "@/lib/build/verify-types";
import type { GenFile } from "@/lib/files";
import { sampleProject } from "../scripts/sample-project";
import { parseFiles } from "@/lib/files";

const report = (name: string): RunnerReport => JSON.parse(readFileSync(`tests/fixtures/runner-reports/${name}.json`, "utf8"));
const GOOD = report("nodb");
const TYPE_ERROR = report("type-error");
const quiet = { log: () => {}, error: () => {} };
const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;

// The sample project's frontend part, as the history stores it
const sample = sampleProject("good");
const parts = () => ({
  frontend: file("app/page.tsx", sample.files.find((f) => f.path === "app/page.tsx")!.content) + file("app/login/page.tsx", sample.files.find((f) => f.path === "app/login/page.tsx")!.content),
  backend: file("app/api/items/route.ts", sample.files.find((f) => f.path === "app/api/items/route.ts")!.content),
  database: sample.files.find((f) => f.path === "prisma/schema.prisma")!.content,
});
const homeOf = (files: GenFile[]) => files.find((f) => f.path === "app/page.tsx")!.content;
const BROKEN_HOME = 'export default function Home() { const n: number = "three"; return <p>{n}</p>; }';
const brokenParts = () => ({ ...parts(), frontend: file("app/page.tsx", BROKEN_HOME) + file("app/login/page.tsx", "export default function L() { return <p>l</p>; }") });

/** A sandbox that decides from the project's files what to report (like a real one would). */
function fakeSandbox(decide: (files: GenFile[], round: number) => RunnerReport | Error, over: Partial<Sandbox> = {}) {
  const runs: { round: number; files: GenFile[] }[] = [];
  const sandbox: Sandbox = {
    name: "fake",
    requiresDatabase: false,
    async verify(input: VerifyInput) {
      runs.push({ round: input.round, files: input.files });
      const r = decide(input.files, input.round);
      if (r instanceof Error) throw r;
      return r;
    },
    ...over,
  };
  return { sandbox, runs };
}
const brokenIfHome = (files: GenFile[]) => (homeOf(files).includes('"three"') ? TYPE_ERROR : GOOD);

function deps(sandbox: Sandbox, callAI: CallAI, over: Partial<VerifyLoopDeps> = {}) {
  const events: Record<string, unknown>[] = [];
  const d: VerifyLoopDeps = { sandbox, callAI, emit: (e) => events.push(e), deadline: Date.now() + 60 * 60_000, log: quiet, sleep: async () => {}, ...over };
  return { d, events };
}
const fixedHome = file("app/page.tsx", "export default function Home() { const n: number = 3; return <p>{n}</p>; }");
const noAI: CallAI = async () => {
  throw new Error("the AI must not be called");
};

describe("verifyAndRepair", () => {
  it("a build that passes the first check is delivered without calling the AI", async () => {
    const s = fakeSandbox(() => GOOD);
    const { d, events } = deps(s.sandbox, noAI);
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, d);
    expect(o).toMatchObject({ status: "passed", ok: true, degraded: true });
    expect(s.runs).toHaveLength(1);
    expect(o.parts).toEqual(parts());
    expect(events.map((e) => `${e.type}:${e.status}`)).toEqual(["verify:start", "verify:passed"]);
  });

  it("repairs a type error with the real error text and delivers only after the NEXT check passes", async () => {
    const s = fakeSandbox(brokenIfHome);
    const prompts: string[] = [];
    const ai: CallAI = async (p, extra) => {
      prompts.push(p);
      expect(extra?.agent).toBe("fixer");
      return fixedHome;
    };
    const { d, events } = deps(s.sandbox, ai);
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, d);
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(s.runs.map((r) => r.round)).toEqual([0, 1]);
    expect(homeOf(s.runs[1].files)).toContain("const n: number = 3"); // the second check ran the FIXED code
    expect(o.parts.frontend).toContain("const n: number = 3");
    expect(prompts[0]).toContain("app/page.tsx:1:40 [typecheck TS2322] Type 'string' is not assignable to type 'number'.");
    expect(o.rounds).toMatchObject([{ round: 0, ok: false, errors: 1, fixed: ["app/page.tsx"] }, { round: 1, ok: true, errors: 0 }]);
    expect(events.map((e) => `${e.status}`)).toEqual(["start", "failed", "fixing", "start", "passed"]);
    expect(o.message).toMatch(/after 1 repair/);
  });

  it("gives up after the repair rounds, uses a stronger model from the third repair, and is NOT ok", async () => {
    const s = fakeSandbox(() => TYPE_ERROR);
    const agents: string[] = [];
    const ai: CallAI = async (_p, extra) => {
      agents.push(String(extra?.agent));
      return file("app/page.tsx", BROKEN_HOME); // the Fixer keeps failing
    };
    const { d } = deps(s.sandbox, ai, { maxRepairs: 4 });
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, d);
    expect(o).toMatchObject({ status: "unfixed", ok: false });
    expect(s.runs).toHaveLength(5); // first check + 4 repairs, each re-checked
    expect(agents).toEqual(["fixer", "fixer", "fixer-strong", "fixer-strong"]);
    expect(o.errors[0]).toMatchObject({ file: "app/page.tsx" });
  });

  it("does not waste AI calls on problems the code cannot fix (npm down, sandbox crash)", async () => {
    const s = fakeSandbox(() => ({ ...GOOD, ok: false, steps: [{ name: "install", status: "failed", ms: 1, output: "npm error code ETIMEDOUT" }] }));
    const { d } = deps(s.sandbox, noAI);
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, d);
    expect(o).toMatchObject({ status: "infrastructure", ok: false });
    expect(o.message).toMatch(/cannot fix/);
    expect(s.runs).toHaveLength(1);
  });

  it("retries a sandbox failure once; a second failure is an infrastructure failure, not a bad build", async () => {
    let n = 0;
    const flaky = fakeSandbox(() => (++n === 1 ? new SandboxError("container crashed", true) : GOOD));
    expect((await verifyAndRepair({ spec: "x", parts: parts() }, deps(flaky.sandbox, noAI).d)).status).toBe("passed");
    expect(flaky.runs).toHaveLength(2);

    const dead = fakeSandbox(() => new SandboxError("Cloud Run is down", true));
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, deps(dead.sandbox, noAI).d);
    expect(o).toMatchObject({ status: "infrastructure", message: expect.stringContaining("Cloud Run is down") });
    expect(dead.runs).toHaveLength(2);

    const misconfigured = fakeSandbox(() => new SandboxError("HTTP 403", false));
    await verifyAndRepair({ spec: "x", parts: parts() }, deps(misconfigured.sandbox, noAI).d);
    expect(misconfigured.runs).toHaveLength(1); // a permission problem is not retried
  });

  it("stops when the Fixer produces no usable change twice in a row", async () => {
    const s = fakeSandbox(() => TYPE_ERROR);
    const { d } = deps(s.sandbox, async () => "I think the problem is the type of n.");
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, d);
    expect(o.status).toBe("unfixed");
    expect(s.runs).toHaveLength(2);
    expect(o.message).toMatch(/could not produce a usable change/);
  });

  it("tells the Fixer which of its files were refused", async () => {
    const s = fakeSandbox(brokenIfHome);
    const prompts: string[] = [];
    let n = 0;
    const ai: CallAI = async (p) => {
      prompts.push(p);
      return ++n === 1 ? file("next.config.mjs", "export default {}") : fixedHome;
    };
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, deps(s.sandbox, ai).d);
    expect(o.status).toBe("passed");
    expect(prompts[1]).toContain("next.config.mjs (this file is owned by the platform and cannot be changed)");
  });

  it("an AI outage while repairing is an infrastructure failure", async () => {
    const s = fakeSandbox(() => TYPE_ERROR);
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, deps(s.sandbox, async () => { throw new AiUnavailableError([]); }).d);
    expect(o).toMatchObject({ status: "infrastructure", message: expect.stringMatching(/AI service was unavailable/) });
  });

  it("a check without a database does not count as proof when the sandbox is supposed to have one", async () => {
    const strict = fakeSandbox(() => GOOD, { requiresDatabase: true });
    expect((await verifyAndRepair({ spec: "x", parts: parts() }, deps(strict.sandbox, noAI).d)).status).toBe("infrastructure");
    const lenient = fakeSandbox(() => GOOD, { requiresDatabase: false });
    expect((await verifyAndRepair({ spec: "x", parts: parts() }, deps(lenient.sandbox, noAI).d)).status).toBe("passed");
  });

  it("stops cleanly when there is no time left", async () => {
    const s = fakeSandbox(() => GOOD);
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, deps(s.sandbox, noAI, { deadline: Date.now() + 30_000 }).d);
    expect(o.status).toBe("timeout");
    expect(s.runs).toHaveLength(0);
  });

  it("never lets the Fixer change files the platform owns, even if the AI insists", async () => {
    const s = fakeSandbox(() => TYPE_ERROR);
    const { d } = deps(s.sandbox, async () => file("next.config.mjs", "export default { typescript: { ignoreBuildErrors: true } }") + file("middleware.ts", "export {}"), { maxRepairs: 2 });
    await verifyAndRepair({ spec: "x", parts: brokenParts() }, d);
    for (const run of s.runs) expect(run.files.find((f) => f.path === "next.config.mjs")!.content).not.toContain("ignoreBuildErrors");
  });
});

describe("failureReport", () => {
  it("explains what was tried and what still fails", async () => {
    const s = fakeSandbox(() => TYPE_ERROR);
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, deps(s.sandbox, async () => file("app/page.tsx", BROKEN_HOME), { maxRepairs: 1 }).d);
    const text = failureReport(o);
    expect(text).toContain("# Build verification FAILED");
    expect(text).toContain("not delivered as finished");
    expect(text).toMatch(/\| first check \| failed \| 1 \|/);
    expect(text).toContain("app/page.tsx:1: Type 'string' is not assignable");
  });
});

void parseFiles;
