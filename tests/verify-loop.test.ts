import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AiUnavailableError } from "@/lib/ai/types";
import type { CallAI } from "@/lib/build/ai-call";
import { failureReport, verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import { SandboxError, type RunnerReport, type Sandbox, type VerifyInput } from "@/lib/build/verify-types";
import type { GenFile } from "@/lib/files";
import { sampleProject } from "../scripts/sample-project";
import { parseFiles } from "@/lib/files";
import { FAKE } from "./fixtures/fake-secrets";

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

  it("passes every step of a running check on as a 'check' event, and tells which files the Fixer changed", async () => {
    // a sandbox that reports its steps while it runs (sandbox/runner.mjs does, through the local or Cloud Run sandbox)
    const sandbox: Sandbox = {
      name: "live",
      requiresDatabase: false,
      async verify(input: VerifyInput) {
        const r = brokenIfHome(input.files);
        input.onStep?.({ name: "install", status: "working" });
        input.onStep?.({ name: "install", status: "ok", ms: 1200 });
        input.onStep?.({ name: "typecheck", status: "working" });
        input.onStep?.({ name: "typecheck", status: r.ok ? "ok" : "failed", ms: 800 });
        return r;
      },
    };
    const { d, events } = deps(sandbox, async () => fixedHome);
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, d);
    expect(o.ok).toBe(true);
    expect(events.map((e) => (e.type === "check" ? `check:${e.round}:${e.step}:${e.status}` : `${e.type}:${e.status}`))).toEqual([
      "verify:start",
      "check:0:install:working",
      "check:0:install:ok",
      "check:0:typecheck:working",
      "check:0:typecheck:failed",
      "verify:failed",
      "verify:fixing",
      "verify:start",
      "check:1:install:working",
      "check:1:install:ok",
      "check:1:typecheck:working",
      "check:1:typecheck:ok",
      "verify:passed",
    ]);
    expect(events.find((e) => e.type === "check" && e.step === "install" && e.status === "ok")).toMatchObject({ ms: 1200 });
    expect(events.filter((e) => e.type === "verify" && e.status === "start")[1]).toMatchObject({ round: 1, fixed: ["app/page.tsx"], changed: 1 });
    // each step's time is in the round's result too, for a sandbox that cannot report while it runs
    expect(events.find((e) => e.type === "verify" && e.status === "failed")!.steps).toEqual(TYPE_ERROR.steps.map((s) => ({ name: s.name, status: s.status, ms: s.ms })));
  });

  it("gives up after the repair rounds, uses a stronger model from the third repair, and is NOT ok", async () => {
    // each check gets one step further (progress), but the build never passes: all repair rounds are used
    const s = fakeSandbox((_f, round) => ({ ...TYPE_ERROR, steps: [...Array.from({ length: round }, (_, i) => ({ name: `extra-${i}`, status: "ok" as const, ms: 1, output: "" })), ...TYPE_ERROR.steps] }));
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

  it("stops early when repairs do not reduce the errors: tries a rewrite once, then stops and saves money", async () => {
    const s = fakeSandbox(() => TYPE_ERROR); // the same error after every repair
    const prompts: string[] = [];
    const logs: string[] = [];
    const ai: CallAI = async (p) => (prompts.push(p), file("app/page.tsx", BROKEN_HOME));
    const { d } = deps(s.sandbox, ai, { maxRepairs: 5 });
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, { ...d, log: { log: (...a: unknown[]) => logs.push(a.join(" ")), error: () => {} } });
    expect(o).toMatchObject({ status: "unfixed", ok: false });
    expect(o.message).toMatch(/^Stopped early to save cost: 2 repair rounds in a row did not reduce the errors \(errors per check: 1 -> 1 -> 1\)/);
    expect(s.runs).toHaveLength(3); // not 6: first check, a patch, a rewrite, then stop
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain("ANOTHER WAY THIS TIME");
    expect(prompts[1]).toContain("ANOTHER WAY THIS TIME"); // the second strategy before giving up
    expect(logs.some((l) => l.startsWith("FIXER STRATEGY") && l.includes('"strategy":"rewrite"'))).toBe(true);
    expect(logs.some((l) => l.startsWith("BUILD STOPPED EARLY"))).toBe(true);
    expect(logs.find((l) => l.startsWith("FIXER {") && l.includes('"round":1'))).toContain('"before":1');
  });

  it("a check that gets further counts as progress even with more errors (the next step found new problems)", async () => {
    // round 0: the Prisma schema check fails (1 error); round 1: the schema passes, the type check then finds 2 errors;
    // round 2: the type check finds 2 errors again (no progress: the rewrite is tried); round 3: passes
    const steps = TYPE_ERROR.steps;
    const twoErrors = { ...steps[5], output: "app/page.tsx(1,40): error TS2322: Type 'string' is not assignable to type 'number'.\napp/login/page.tsx(2,1): error TS2304: Cannot find name 'x'.\n" };
    const s = fakeSandbox((_f, round) =>
      round === 0
        ? { ...TYPE_ERROR, steps: [steps[0], steps[1], { ...steps[2], status: "failed" as const, output: "prisma/schema.prisma:3 Error validating: unknown field" }, ...steps.slice(3, 5), { ...steps[5], status: "skipped" as const, output: "" }, ...steps.slice(6)] }
        : round <= 2
          ? { ...TYPE_ERROR, steps: [...steps.slice(0, 5), twoErrors, ...steps.slice(6)] }
          : GOOD,
    );
    const { d } = deps(s.sandbox, async () => file("app/page.tsx", BROKEN_HOME), { maxRepairs: 5 });
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, d);
    expect(o.status).toBe("passed"); // 1 -> 2 errors was progress (a later step), 2 -> 2 was not: one rewrite, then it passed
    expect(s.runs).toHaveLength(4);
  });

  it("does not waste AI calls on problems the code cannot fix (npm down, sandbox crash)", async () => {
    const s = fakeSandbox(() => ({ ...GOOD, ok: false, steps: [{ name: "install", status: "failed", ms: 1, output: "npm error code ETIMEDOUT" }] }));
    const { d } = deps(s.sandbox, noAI);
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, d);
    expect(o).toMatchObject({ status: "infrastructure", ok: false });
    expect(o.message).toMatch(/cannot fix/);
    expect(s.runs).toHaveLength(1);
  });

  it("Prisma's engine download failed (the network): stops as infrastructure without asking the Fixer; a real schema error does reach the Fixer", async () => {
    const offline = fakeSandbox(() => report("engine-download"));
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, deps(offline.sandbox, noAI).d);
    expect(o).toMatchObject({ status: "infrastructure", ok: false, message: expect.stringContaining("request to https://binaries.prisma.sh/") });
    expect(o.message).not.toContain("schema.prisma"); // the user is not told that their schema is wrong
    expect(offline.runs).toHaveLength(1);

    const badSchema = fakeSandbox((_files, round) => (round ? GOOD : report("schema-error")));
    const prompts: string[] = [];
    const ai: CallAI = async (p) => (prompts.push(p), fixedHome);
    expect((await verifyAndRepair({ spec: "x", parts: parts() }, deps(badSchema.sandbox, ai).d)).status).toBe("passed");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('prisma/schema.prisma:16 [prisma-validate] Type "Owner" is neither a built-in type');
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

describe("security in the loop", () => {
  const SECURE = report("secure");
  const LEAKY_HOME = `const STRIPE = "${FAKE.stripeLive()}";\nexport default function Home() { return <p>{STRIPE.length}</p>; }`;
  const leakyParts = () => ({ ...parts(), frontend: file("app/page.tsx", LEAKY_HOME) + file("app/login/page.tsx", "export default function L() { return <p>l</p>; }") });
  const cleanHome = file("app/page.tsx", "const STRIPE = process.env.STRIPE_SECRET_KEY ?? '';\nexport default function Home() { return <p>{STRIPE.length}</p>; }");

  it("a hardcoded key is repaired BEFORE any sandbox time is spent, and the Fixer is told how (key masked in the error)", async () => {
    const s = fakeSandbox(() => SECURE);
    const prompts: string[] = [];
    const { d, events } = deps(s.sandbox, async (p) => (prompts.push(p), cleanHome));
    const o = await verifyAndRepair({ spec: "x", parts: leakyParts() }, d);
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(s.runs).toHaveLength(1); // round 0 never reached the sandbox
    expect(s.runs[0].round).toBe(1);
    expect(o.rounds[0]).toMatchObject({ ok: false, errors: 1, steps: [{ name: "secrets", status: "failed" }], fixed: ["app/page.tsx"] });
    expect(prompts[0]).toContain("[secrets live key]".replace("live key", "stripe-live"));
    expect(prompts[0]).toMatch(/Hardcoded a live Stripe key \(sk_l\.\.\.\)/);
    expect(prompts[0]).toContain("SECURITY FINDINGS");
    expect(events.find((e) => e.status === "failed")).toMatchObject({ detail: expect.stringContaining("app/page.tsx:1") });
  });

  it("a secret the Fixer does not remove ends as a failure, and the sandbox is never even started", async () => {
    const s = fakeSandbox(() => SECURE);
    const { d } = deps(s.sandbox, async () => file("app/page.tsx", LEAKY_HOME), { maxRepairs: 2 });
    const o = await verifyAndRepair({ spec: "x", parts: leakyParts() }, d);
    expect(o).toMatchObject({ status: "unfixed", ok: false });
    expect(s.runs).toHaveLength(0);
    expect(o.errors[0]).toMatchObject({ step: "secrets", file: "app/page.tsx", line: 1 });
    expect(o.security).toMatchObject({ blocked: true });
  });

  it("a passing build carries the security verdict: probes and audit, not blocked", async () => {
    const s = fakeSandbox(() => SECURE);
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, deps(s.sandbox, noAI).d);
    expect(o.status).toBe("passed");
    expect(o.security).toMatchObject({ blocked: false, probes: { failed: 0 }, secrets: { blocking: 0 } });
    expect(o.security!.probes.passed).toBeGreaterThanOrEqual(12);
  });

  it("a failing attack (real report) goes to the Fixer as a [security] error with the file, and is repaired", async () => {
    const adminOpen = report("sec-admin-open");
    const s = fakeSandbox((files) => (files.find((f) => f.path === "app/api/admin/users/route.ts")?.content.includes("requireAdmin") ? SECURE : adminOpen));
    const prompts: string[] = [];
    const fixedRoute = file("app/api/admin/users/route.ts", 'import { NextResponse } from "next/server";\nimport { requireAdmin, unauthorized } from "@/lib/session";\nexport async function GET(req: Request) { const a = await requireAdmin(req); if (!a) return unauthorized(); return NextResponse.json([]); }');
    const p0 = { ...parts(), backend: parts().backend + file("app/api/admin/users/route.ts", "export async function GET() { return Response.json([]); }") };
    const o = await verifyAndRepair({ spec: "x", parts: p0 }, deps(s.sandbox, async (p) => (prompts.push(p), fixedRoute)).d);
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(prompts[0]).toContain("[security admin-access] [critical] Admin API routes need a real admin session. GET with forged session cookie answered 200");
    expect(prompts[0]).toContain("app/api/admin/users/route.ts"); // the file is shown to the model
    expect(prompts[0]).toContain("requireAdmin(req)");
    expect(o.security!.blocked).toBe(false);
  });

  it("the Fixer cannot 'fix' a finding by rewriting the security libraries", async () => {
    const adminOpen = report("sec-admin-open");
    const s = fakeSandbox(() => adminOpen);
    const weaken = file("lib/session.ts", "export const requireAdmin = async () => ({ id: 'anyone' });") + file("lib/security.ts", "export const rateLimit = () => ({ ok: true, retryAfter: 0 });");
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, deps(s.sandbox, async () => weaken, { maxRepairs: 1 }).d);
    expect(o.status).toBe("unfixed");
    for (const run of s.runs) {
      const session = run.files.find((f) => f.path === "lib/session.ts");
      expect(session?.content ?? "").not.toContain("anyone");
    }
  });
});

describe("failureReport", () => {
  it("explains what was tried and what still fails", async () => {
    const s = fakeSandbox(() => TYPE_ERROR);
    const o = await verifyAndRepair({ spec: "x", parts: brokenParts() }, deps(s.sandbox, async () => file("app/page.tsx", BROKEN_HOME), { maxRepairs: 1 }).d);
    const text = failureReport(o);
    expect(text.startsWith("# Not verified - Build verification FAILED")).toBe(true); // honest from the first line
    expect(text).toContain("Nothing in this draft is confirmed to work");
    expect(text).not.toMatch(/\[x\]/i);
    expect(text).toContain("not delivered as finished");
    expect(text).toMatch(/\| first check \| failed \| 1 \|/);
    expect(text).toContain("app/page.tsx:1: Type 'string' is not assignable");
  });
});

void parseFiles;

describe("browser checks (Phase 2b-2)", () => {
  const PNG = "iVBORw0KGgo" + "A".repeat(40);
  const fail = { id: "cart-keep", title: "Items stay in the cart", severity: "high" as const, status: "fail" as const, route: "/", group: "browser" };
  const BAD: RunnerReport = { ...GOOD, ok: false, steps: [...GOOD.steps, { name: "browser", status: "failed", ms: 1, output: "x" }], browser: [fail], browserShots: [{ id: "cart-keep", png: PNG }], browserCapable: true, browserEnforced: true };

  it("a failed build carries the browser results and the screenshots, and the Fixer got the page file", async () => {
    const prompts: string[] = [];
    const ai: CallAI = async (p) => (prompts.push(p), fixedHome);
    const { d } = deps(fakeSandbox(() => BAD).sandbox, ai, { maxRepairs: 1 });
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, d);
    expect(o).toMatchObject({ ok: false, status: "unfixed", browser: { tested: true, failed: 1 }, browserShots: [{ id: "cart-keep", png: PNG }] });
    expect(prompts[0]).toMatch(/app\/page\.tsx \[browser cart-keep\]/);
    expect(failureReport(o)).toMatch(/## Real browser checks/);
  });

  it("a delivered build never carries screenshots, even when the report has some (report-only mode)", async () => {
    const { d } = deps(fakeSandbox(() => ({ ...BAD, ok: true, steps: GOOD.steps, browserEnforced: false })).sandbox, noAI);
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, d);
    expect(o).toMatchObject({ ok: true, browserShots: [], browser: { enforced: false, failed: 1, warnings: ["cart-keep"] } });
  });

  it("BROWSER_ENFORCE=0 reaches the sandbox; by default nothing is sent", async () => {
    const seen: (boolean | undefined)[] = [];
    const s = fakeSandbox(() => GOOD, { verify: async (i: VerifyInput) => (seen.push(i.browserEnforce), GOOD) });
    await verifyAndRepair({ spec: "x", parts: parts() }, deps(s.sandbox, noAI).d);
    await verifyAndRepair({ spec: "x", parts: parts() }, deps(s.sandbox, noAI, { browserEnforce: false }).d);
    expect(seen).toEqual([undefined, false]);
  });
});
