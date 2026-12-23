// The public benchmark: the prompt suite, what is measured, the release rule, the runner (with the REAL pipeline, verify loop
// and AI router; only the AI answers and the sandbox are fake), storage, the public page and the workflow.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BENCH_PROMPTS, suitePrompts } from "@/benchmarks/prompts";
import { compareRuns, measureBuild, summarizeRun, tolerances, type BenchRecord, type BenchSummary } from "@/lib/benchmark";
import { CostCollector, runBenchmark, runMarkdown } from "@/lib/benchmark-runner";
import { summarizeCosts } from "@/lib/costs";
import { createRouter } from "@/lib/ai/router";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { verifyAndRepair, type RoundRecord, type VerifyOutcome } from "@/lib/build/verify-loop";
import { meterSandbox } from "@/lib/build/metered-sandbox";
import { SandboxError, type RunnerReport, type Sandbox } from "@/lib/build/verify-types";
import { scriptedAI } from "./fixtures/scripted-ai";
import { FAKE } from "./fixtures/fake-secrets";

const { dbMock } = vi.hoisted(() => ({ dbMock: { benchmarkRun: { create: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() }, rateLimit: {} } }));
vi.mock("@/lib/db", () => ({ db: dbMock }));
import { memoryLimitStore, setLimitStore } from "@/lib/rate-limit";

const report = (name: string): RunnerReport => JSON.parse(readFileSync(`tests/fixtures/runner-reports/${name}.json`, "utf8"));
const noCost = summarizeCosts([], []);

describe("the prompt suite", () => {
  it("50 unique prompts in the full trend (+3 everyday ideas for the standard suite); 10 for releases and 5 for the pilot", () => {
    expect(BENCH_PROMPTS).toHaveLength(53);
    expect(new Set(BENCH_PROMPTS.map((p) => p.id)).size).toBe(53);
    expect(new Set(BENCH_PROMPTS.map((p) => p.prompt)).size).toBe(53);
    const gate = suitePrompts("gate");
    expect(gate).toHaveLength(10);
    expect(new Set(gate.map((p) => p.category)).size).toBe(10);
    const pilot = suitePrompts("pilot");
    expect(pilot.map((p) => p.category).sort()).toEqual(["booking", "clinic", "saas", "school", "shop"]);
    expect(pilot.every((p) => p.gate)).toBe(true); // the pilot also measures what the release check will use
    expect(suitePrompts("full")).toHaveLength(50);
    for (const p of BENCH_PROMPTS) expect(p.prompt.length, p.id).toBeGreaterThan(80);
  });
});

const round = (n: number, steps: [string, string][], ok = false): RoundRecord => ({ round: n, ok, errors: ok ? 0 : 1, ms: 1, steps: steps.map(([name, status]) => ({ name, status })), fixed: [] });
const outcome = (status: VerifyOutcome["status"], rounds: RoundRecord[], extra: Partial<VerifyOutcome> = {}): VerifyOutcome =>
  ({ status, ok: status === "passed", parts: { frontend: "", backend: "", database: "" }, rounds, errors: [], report: null, degraded: false, security: null, journeys: null, browser: null, browserShots: [], message: "", ...extra }) as VerifyOutcome;

describe("what one build measures", () => {
  it("first try = the first round that ran in the sandbox (quick pre-checks are counted apart)", () => {
    const r = measureBuild({
      id: "a", category: "shop", msTotal: 600_000, msToVerified: 540_000, cost: noCost,
      outcome: outcome("passed", [
        round(0, [["accessibility", "failed"]]),
        round(1, [["install", "ok"], ["typecheck", "ok"], ["build", "ok"], ["journeys", "failed"]]),
        round(2, [["install", "ok"], ["typecheck", "ok"], ["build", "ok"], ["journeys", "ok"]], true),
      ], { security: { probes: { passed: 9, failed: 1, skipped: 0, warnings: [] }, audit: { counts: { critical: 0, high: 2, moderate: 3, low: 1 }, blocking: 0, accepted: 0 }, secrets: { blocking: 0, testKeys: 0 }, blocked: false, reasons: [] } }),
    });
    expect(r).toMatchObject({ status: "passed", compiledFirstTry: true, journeysFirstTry: false, workingFirstTry: false, preChecks: 1, repairs: 1, sandboxRuns: 2, msToWorking: 540_000 });
    expect(r.security).toEqual({ blocked: false, probeFailures: 1, auditHighCritical: 2, secrets: 0, findings: 3 });
  });

  it("a type error on the first run means 'not compiled first try'; a build that never reached the sandbox is not judged", () => {
    const failed = measureBuild({ id: "b", category: "saas", msTotal: 1, msToVerified: 1, cost: noCost, outcome: outcome("unfixed", [round(0, [["install", "ok"], ["typecheck", "failed"], ["build", "skipped"]])]) });
    expect(failed).toMatchObject({ compiledFirstTry: false, journeysFirstTry: false, msToWorking: null });
    // types fine but the production build crashed (for example a page that fails to prerender): not compiled either
    const buildFailed = measureBuild({ id: "d", category: "saas", msTotal: 1, msToVerified: 1, cost: noCost, outcome: outcome("unfixed", [round(0, [["install", "ok"], ["typecheck", "ok"], ["build", "failed"]])]) });
    expect(buildFailed.compiledFirstTry).toBe(false);
    const outage = measureBuild({ id: "c", category: "saas", msTotal: 1, msToVerified: null, cost: noCost, outcome: null, error: new Error("The AI service is temporarily unavailable.") });
    expect(outage).toMatchObject({ status: "error", compiledFirstTry: null, repairs: 0, error: "The AI service is temporarily unavailable." });
  });
});

const rec = (over: Partial<BenchRecord>): BenchRecord => ({
  id: "x", category: "shop", status: "passed", compiledFirstTry: true, journeysFirstTry: true, workingFirstTry: true, preChecks: 0, repairs: 0, sandboxRuns: 1,
  security: { blocked: false, probeFailures: 0, auditHighCritical: 0, secrets: 0, findings: 0 }, journeys: { passed: 10, failed: 0 }, msToWorking: 600_000, msTotal: 600_000,
  cost: { totalUsd: 2, aiUsd: 1.9, sandboxUsd: 0.1, tokensIn: 400_000, tokensOut: 200_000, aiCalls: 14, sandboxMs: 300_000, unpricedModels: [] }, ...over,
});

describe("the totals of a run", () => {
  it("percentages are of the builds that were judged; time and cost use medians and averages", () => {
    const s = summarizeRun([
      rec({ id: "1" }),
      rec({ id: "2", compiledFirstTry: false, journeysFirstTry: false, workingFirstTry: false, repairs: 2, msToWorking: 1_200_000, cost: { ...rec({}).cost, totalUsd: 4 } }),
      rec({ id: "3", status: "unfixed", compiledFirstTry: true, journeysFirstTry: false, workingFirstTry: false, repairs: 5, msToWorking: null, security: { blocked: true, probeFailures: 2, auditHighCritical: 0, secrets: 1, findings: 3 } }),
      rec({ id: "4", status: "infrastructure", compiledFirstTry: null, journeysFirstTry: null, workingFirstTry: null, repairs: 0, msToWorking: null, security: null }),
    ]);
    expect(s).toMatchObject({ builds: 4, judged: 3, notJudged: 1, delivered: 2, compiledFirstTryPct: 66.7, journeysFirstTryPct: 33.3, workingFirstTryPct: 33.3, deliveredPct: 50, avgRepairs: 2.33, securityFindingsPerBuild: 1, securityBlocked: 1, medianMinutesToWorking: 15, avgCostUsd: 2.5, medianCostUsd: 2, totalCostUsd: 10, avgTokensPerBuild: 600_000, avgSandboxMinutes: 5 });
  });
});

describe("the release rule", () => {
  const base = summarizeRun(Array.from({ length: 50 }, (_, i) => rec({ id: String(i), compiledFirstTry: i < 40, journeysFirstTry: i < 30 })));
  const with_ = (over: Partial<BenchSummary>): BenchSummary => ({ ...base, ...over });

  it("small runs need a bigger change before they count (AI results vary)", () => {
    expect(tolerances(10).pctDrop).toBe(20);
    expect(tolerances(50).pctDrop).toBe(8);
  });

  it("passes within the noise, fails on a clear drop in any rate", () => {
    expect(compareRuns(with_({ compiledFirstTryPct: 75 }), base).verdict).toBe("pass"); // 80 -> 75
    const r = compareRuns(with_({ compiledFirstTryPct: 70, journeysFirstTryPct: 50 }), base);
    expect(r.verdict).toBe("regressed");
    expect(r.regressions).toEqual([expect.stringContaining("Compiled on the first try fell from 80% to 70%"), expect.stringContaining("All journeys passed")]);
  });

  it("more repairs, more security findings, a newly blocked build, slower, or more tokens or sandbox minutes also fail it", () => {
    expect(compareRuns(with_({ avgRepairs: base.avgRepairs + 0.6 }), base).verdict).toBe("regressed");
    expect(compareRuns(with_({ securityFindingsPerBuild: 0.6 }), base).verdict).toBe("regressed");
    expect(compareRuns(with_({ securityBlocked: 1 }), base).verdict).toBe("regressed");
    expect(compareRuns(with_({ medianMinutesToWorking: 14 }), base).verdict).toBe("regressed"); // 10 -> 14 (+40%)
    expect(compareRuns(with_({ avgTokensPerBuild: 800_000 }), base).verdict).toBe("regressed");
    expect(compareRuns(with_({ avgSandboxMinutes: 7 }), base).verdict).toBe("regressed");
  });

  it("a provider price change alone never blocks a release (Gemini Flash doubles on 2027-01-01)", () => {
    const r = compareRuns(with_({ avgCostUsd: base.avgCostUsd * 2 }), base);
    expect(r.verdict).toBe("pass");
    expect(r.notes[0]).toMatch(/does not block a release/);
  });

  it("too many outages make a run inconclusive; the first run is the baseline", () => {
    expect(compareRuns(with_({ builds: 10, judged: 6 }), base).verdict).toBe("inconclusive");
    expect(compareRuns(base, null).verdict).toBe("no-baseline");
  });
});

describe("the runner, with the real pipeline, verify loop and AI router", () => {
  it("builds each prompt, measures it, and counts its AI calls and sandbox time for it alone", async () => {
    const ai = scriptedAI({
      fixer: () => `=== FILE: app/page.tsx ===\nexport default function Home() { const n: number = 1; return <main>{n}</main>; }\n`,
    });
    const collector = new CostCollector();
    const router = createRouter({
      adapters: [{ id: "gemini", configured: () => true, call: async (c) => ({ text: (await ai.callAI(c.prompt, c.opts)) || "ok", tokensIn: 1000, tokensOut: 500, finishReason: "STOP", firstTokenMs: 1, truncated: false }) }],
      env: () => ({ GEMINI_API_KEY: "x", AI_ROUTING: JSON.stringify({ default: ["gemini:gemini-3.8-flash"] }) }),
      onCall: collector.aiCall,
      log: { log() {}, warn() {}, error() {} },
      sleep: async () => {},
    });
    // prompt 1: a type error on the first check, fixed in one repair; prompt 2: passes at once; prompt 3: the sandbox is down
    let t = 0;
    const raw: Sandbox = {
      name: "fake",
      requiresDatabase: false,
      async verify(input) {
        t += 300_000; // 5 minutes per sandbox run
        const files = input.files.map((f) => f.path).join(",");
        if (files.includes("broken")) throw new SandboxError("sandbox down", false);
        const home = input.files.find((f) => f.path === "app/page.tsx")?.content ?? "";
        if (input.round === 0 && home.includes("TYPE_ERROR_HERE")) return report("type-error");
        return report("nodb");
      },
    };
    const sandbox = meterSandbox(raw, "cloudrun", collector.sandboxRun, () => t);
    const prompts = [
      { id: "p1", category: "shop" as const, prompt: "TYPE_ERROR_HERE a corner shop with cart and admin" },
      { id: "p2", category: "saas" as const, prompt: "an invoicing app for freelancers with clients" },
      { id: "p3", category: "clinic" as const, prompt: "broken clinic booking" },
    ];
    const pipeline: typeof runBuildPipeline = async (input, d) => {
      const r = await runBuildPipeline(input, { ...d, sleep: async () => {} });
      // mark the projects the fake sandbox should treat differently (the scripted AI writes the same site for every prompt)
      const tag = input.prompt.includes("TYPE_ERROR_HERE") ? "TYPE_ERROR_HERE" : input.prompt.includes("broken") ? "broken" : "";
      return tag === "broken" ? { ...r, frontend: r.frontend + "\n=== FILE: app/broken/page.tsx ===\nexport default function B() { return null; }\n" } : tag ? { ...r, frontend: r.frontend.replace(/(=== FILE: app\/page\.tsx ===\n)/, `$1// ${tag}\n`) } : r;
    };
    const done: string[] = [];
    const { records, summary } = await runBenchmark(prompts, {
      generate: router.generateText,
      pipeline,
      verify: (i) => verifyAndRepair({ spec: i.spec, parts: i.parts }, { sandbox, callAI: i.callAI, emit: () => {}, deadline: i.deadline, sleep: async () => {} }),
      collector,
      concurrency: 1, // the fake sandbox shares one clock: one build at a time keeps each build's minutes exact
      onRecord: (r) => done.push(r.id),
    });

    expect(records.map((r) => r.id)).toEqual(["p1", "p2", "p3"]);
    expect(done.sort()).toEqual(["p1", "p2", "p3"]);
    const [p1, p2, p3] = records;
    expect(p1).toMatchObject({ status: "passed", compiledFirstTry: false, repairs: 1, sandboxRuns: 2 });
    expect(p2).toMatchObject({ status: "passed", compiledFirstTry: true, workingFirstTry: true, repairs: 0, sandboxRuns: 1 });
    expect(p3).toMatchObject({ status: "infrastructure", compiledFirstTry: null });
    // each build's costs are its own: p1 made one more AI call (the Fixer) and used two sandbox runs
    expect(p1.cost.aiCalls).toBe(p2.cost.aiCalls + 1);
    expect(p1.cost.sandboxMs).toBe(600_000);
    expect(p2.cost.sandboxMs).toBe(300_000);
    expect(p2.cost.tokensIn).toBe(p2.cost.aiCalls * 1000);
    expect(p2.cost.totalUsd).toBeGreaterThan(0);
    expect(summary).toMatchObject({ builds: 3, judged: 2, delivered: 2, compiledFirstTryPct: 50 });
    // the same three at once: every AI call still lands on its own build
    const parallel = new CostCollector();
    const router2 = createRouter({
      adapters: [{ id: "gemini", configured: () => true, call: async (c) => { await new Promise((r) => setTimeout(r, Math.random() * 3)); return { text: (await ai.callAI(c.prompt, c.opts)) || "ok", tokensIn: 1000, tokensOut: 500, finishReason: "STOP", firstTokenMs: 1, truncated: false }; } }],
      env: () => ({ GEMINI_API_KEY: "x", AI_ROUTING: JSON.stringify({ default: ["gemini:gemini-3.8-flash"] }) }),
      onCall: parallel.aiCall,
      log: { log() {}, warn() {}, error() {} },
      sleep: async () => {},
    });
    const again = await runBenchmark(prompts, {
      generate: router2.generateText,
      pipeline,
      verify: (i) => verifyAndRepair({ spec: i.spec, parts: i.parts }, { sandbox: meterSandbox(raw, "cloudrun", parallel.sandboxRun), callAI: i.callAI, emit: () => {}, deadline: i.deadline, sleep: async () => {} }),
      collector: parallel,
      concurrency: 3,
    });
    expect(again.records.map((r) => [r.id, r.cost.aiCalls, r.sandboxRuns])).toEqual(records.map((r) => [r.id, r.cost.aiCalls, r.sandboxRuns]));

    const md = runMarkdown("pilot", summary, compareRuns(summary, null), records);
    expect(md).toContain("| p1 | passed | no | ");
    expect(md).toContain("Verdict: inconclusive"); // 2 of 3 judged is under 70%
  }, 60_000);
});

describe("storage and the public page", () => {
  beforeEach(() => {
    setLimitStore(memoryLimitStore());
    vi.clearAllMocks();
  });
  const secret = FAKE.sessionSecretValue();
  const post = async (body: unknown, auth?: string) => {
    const { POST } = await import("@/app/api/benchmark/route");
    return POST(new Request("http://x/api/benchmark", { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) }));
  };
  const run = { suite: "gate", verdict: "pass", summary: summarizeRun([rec({})]), records: [rec({})], regressions: [], commit: "abc", ref: "v1.2.0", event: "release", startedAt: "2026-12-21T00:00:00Z", finishedAt: "2026-12-21T01:00:00Z" };

  it("only the workflow (BENCHMARK_SECRET) can publish a run", async () => {
    vi.stubEnv("BENCHMARK_SECRET", "");
    expect((await post(run, "Bearer x")).status).toBe(503);
    vi.stubEnv("BENCHMARK_SECRET", secret);
    expect((await post(run)).status).toBe(401);
    expect((await post(run, `Bearer ${secret}x`)).status).toBe(401);
    expect((await post({ ...run, suite: "other" }, `Bearer ${secret}`)).status).toBe(400);
    dbMock.benchmarkRun.create.mockResolvedValueOnce({ id: "r1" });
    const ok = await post(run, `Bearer ${secret}`);
    expect(ok.status).toBe(201);
    expect(dbMock.benchmarkRun.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ suite: "gate", verdict: "pass", ref: "v1.2.0" }) }));
    vi.unstubAllEnvs();
  });

  it("the baseline is the newest run of the suite that was not inconclusive; reading is public", async () => {
    const { GET } = await import("@/app/api/benchmark/route");
    dbMock.benchmarkRun.findFirst.mockResolvedValueOnce({ id: "r0", suite: "gate", verdict: "pass", commit: null, ref: null, event: null, summary: JSON.stringify(run.summary), records: "[]", regressions: null, startedAt: new Date(), finishedAt: new Date() });
    const res = await GET(new Request("http://x/api/benchmark?suite=gate&baseline=1"));
    expect(res.status).toBe(200);
    expect((await res.json()).baseline.summary.builds).toBe(1);
    expect(dbMock.benchmarkRun.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { suite: "gate", verdict: { not: "inconclusive" } } }));
    expect((await GET(new Request("http://x/api/benchmark?suite=bad"))).status).toBe(400);
  });

  it("the workflow posts through the proxy (it is not a browser) and a whole run fits the body limit", async () => {
    expect(readFileSync("proxy.ts", "utf8")).toContain('"/api/benchmark"');
    const { bodyLimitFor } = await import("@/lib/body-limit");
    const fifty = JSON.stringify({ ...run, records: Array.from({ length: 50 }, (_, i) => rec({ id: `p${i}`, category: "local-services" })) });
    expect(fifty.length).toBeLessThan(bodyLimitFor("/api/benchmark"));
  });
});

describe("the workflow", () => {
  const wf = readFileSync(".github/workflows/benchmark.yml", "utf8");
  it("runs only when started by hand (every run costs AI money): no release or monthly trigger; never on pull requests", () => {
    const triggers = wf.slice(wf.indexOf("\non:"), wf.indexOf("\npermissions:"));
    expect(triggers).not.toMatch(/release:|schedule:|push:/);
    expect(triggers).toMatch(/workflow_dispatch:/);
    expect(triggers).toMatch(/options: \[standard, pilot, gate, full\]/);
    expect(wf).toContain("SUITE: ${{ inputs.suite }}");
    expect(wf).not.toMatch(/pull_request/);
    expect(wf).toMatch(/permissions:\s*\n\s*contents: read/);
    expect(wf).toContain("--publish");
    expect(wf).toContain("timeout-minutes: 350");
  });
});
