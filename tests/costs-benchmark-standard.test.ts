// Part 7: what every build costs, including failed builds and repair rounds (/admin/costs). Part 8: the "standard" benchmark of
// 8 everyday ideas, `npm run benchmark:local`, and a benchmark that never starts by itself (every run costs AI money).
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeCallAI } from "@/lib/build/ai-call";
import { BENCH_PROMPTS, STANDARD_ORDER, suitePrompts } from "@/benchmarks/prompts";
import { CostCollector, runOne, runMarkdown } from "@/lib/benchmark-runner";
import { compareRuns, summarizeRun } from "@/lib/benchmark";
import type { VerifyOutcome } from "@/lib/build/verify-loop";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} })); // the report is built from plain rows here; never a real database
const root = path.resolve(__dirname, "..");
const at = new Date("2026-12-20T10:00:00Z");

describe("cost of every build", () => {
  it("every AI call of a build names its agent, so writing and repairing can be told apart", async () => {
    const purposes: unknown[] = [];
    const { callAI } = makeCallAI({
      generate: async (_p, o) => (purposes.push(o.meta?.purpose), { text: "x", provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: false }),
      deadline: Date.now() + 60_000,
      userId: "u1",
      purpose: "build",
    });
    await callAI("p", { agent: "frontend" });
    await callAI("p", { agent: "fixer-strong" });
    await callAI("p");
    expect(purposes).toEqual(["build/frontend", "build/fixer-strong", "build"]);
  });

  it("shows what failed builds cost, what one repair round costs, and where the money of first builds goes", async () => {
    const { costReport } = await import("@/lib/build-costs");
    // claude-sonnet-5-5: $10 per 1M output tokens; Cloud Run default 4 vCPU + 8 GiB
    const call = (historyId: string, jobId: string, tokensOut: number, purpose: string) => ({ model: "claude-sonnet-5-5", ok: true, tokensIn: 0, tokensOut, ms: 1, createdAt: at, historyId, jobId, purpose });
    const run = (historyId: string, jobId: string, ms: number, t: number) => ({ mode: "cloudrun", ms, ok: true, createdAt: new Date(at.getTime() + t), historyId, jobId });
    const b = (id: string, status: string, repairs: number | null) => ({ id, userId: "u1", prompt: id, status, cost: 5, createdAt: at, verification: repairs === null ? null : JSON.stringify({ repairs }) });
    const r = costReport({
      days: 7,
      today: at,
      builds: [b("ok", "DONE", 1), b("bad", "FAILED", 2), b("clean", "DONE", 0)],
      buildJobs: new Map([["ok", "j-ok"], ["bad", "j-bad"], ["clean", "j-clean"]]),
      calls: [
        call("ok", "j-ok", 100_000, "build/frontend"), // $1 writing
        call("ok", "j-ok", 20_000, "build/fixer"), // $0.20 repairing
        call("bad", "j-bad", 100_000, "build/frontend"), // $1 writing
        call("bad", "j-bad", 30_000, "build/fixer"), // $0.30
        call("bad", "j-bad", 30_000, "build/fixer-strong"), // $0.30
        call("clean", "j-clean", 50_000, "build/backend"), // $0.50
      ],
      runs: [run("ok", "j-ok", 100_000, 0), run("ok", "j-ok", 50_000, 1), run("bad", "j-bad", 100_000, 0), run("bad", "j-bad", 50_000, 1), run("bad", "j-bad", 50_000, 2)],
    });
    const ok = r.builds.find((x) => x.id === "ok")!;
    expect(ok.stages.writingUsd).toBeCloseTo(1, 6);
    expect(ok.stages.repairsUsd).toBeCloseTo(0.2, 6);
    expect(ok.stages.repairCalls).toBe(1);
    expect(ok.stages.checksUsd).toBeCloseTo(150 * 0.000088, 9);
    const bad = r.builds.find((x) => x.id === "bad")!;
    expect(r.averages.failedBuilds).toBe(1);
    expect(r.averages.failedUsd).toBeCloseTo(bad.build.totalUsd, 6);
    expect(r.averages.failedUsd).toBeCloseTo(1.6 + 200 * 0.000088, 6);
    // repair rounds: ok 1 + bad 2 = 3; money: fixer calls ($0.2 + $0.6) + the re-checks after the first run (50 s + 100 s)
    expect(r.averages.repairRoundUsd).toBeCloseTo((0.8 + 150 * 0.000088) / 3, 6);
    expect(r.byStage).toEqual([
      { stage: "writing", usd: expect.closeTo(2.5, 6) },
      { stage: "repairs", usd: expect.closeTo(0.8, 6) },
      { stage: "checks", usd: expect.closeTo(350 * 0.000088, 6) },
    ]);
    // the averages of finished builds are unchanged by the failed one
    expect(r.averages.doneBuilds).toBe(2);
  });

  it("the admin page shows the failed-build cost, the cost of a repair round and the stages", () => {
    const page = fs.readFileSync(path.join(root, "app/admin/costs/page.tsx"), "utf8");
    expect(page).toContain('label="Spent on failed builds"');
    expect(page).toContain('label="One repair round"');
    expect(page).toContain("First builds: where the money goes");
    expect(page).toMatch(/repairs \{usdText\(b\.stages\.repairsUsd\)\}/);
  });
});

describe("the standard benchmark", () => {
  it("is the 8 everyday ideas, in a fixed order; the published full trend keeps its 50 prompts", () => {
    const s = suitePrompts("standard");
    expect(s.map((p) => p.id)).toEqual([...STANDARD_ORDER]);
    expect(s.map((p) => p.category)).toEqual(["shop", "productivity", "clinic", "school", "portfolio", "shop", "events", "productivity"]);
    expect(s.find((p) => p.id === "app-habits")?.kind).toBe("app");
    expect(suitePrompts("full")).toHaveLength(50);
    expect(suitePrompts("full").some((p) => p.inFull === false)).toBe(false);
    expect(BENCH_PROMPTS.filter((p) => p.standard).map((p) => p.id).sort()).toEqual([...STANDARD_ORDER].sort());
  });

  it("builds an app idea as an app, like a customer who chose App", async () => {
    const seen: unknown[] = [];
    const outcome = { status: "passed", ok: true, parts: { frontend: "", backend: "", database: "" }, rounds: [{ round: 0, ok: true, errors: 0, ms: 1, steps: [{ name: "typecheck", status: "ok" }], fixed: [] }], errors: [], report: null, degraded: false, security: null, journeys: null, browser: null, browserShots: [], message: "" } as unknown as VerifyOutcome;
    const rec = await runOne(suitePrompts("standard").find((p) => p.id === "app-habits")!, {
      generate: async () => ({ text: "", provider: "gemini", model: "m", attempts: [], tokensIn: 0, tokensOut: 0, truncated: false }),
      pipeline: async (input) => (seen.push(input.kind), { spec: "", frontend: "", backend: "", database: "", qa: "", warnings: [], qaPending: false, flowPending: false, pagesPending: false }),
      verify: async () => outcome,
      collector: new CostCollector(),
    });
    expect(seen).toEqual(["app"]);
    expect(rec).toMatchObject({ id: "app-habits", status: "passed", workingFirstTry: true, repairs: 0 });
    const md = runMarkdown("standard", summarizeRun([rec]), compareRuns(summarizeRun([rec]), null), [rec]);
    expect(md).toContain("| Prompt | Status | Passed 1st | Compiled 1st | Journeys 1st | Repairs | Minutes | Cost |");
    expect(md).toContain("| app-habits | passed | yes |");
    expect(md).toMatch(/\| Passed on the first try \(no repairs\) \| 100% of 1 \|/);
  });

  it("npm run benchmark:local runs the standard suite on this machine: one at a time, never published, never a failing exit code", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["benchmark:local"]).toBe("node --env-file-if-exists=.env --conditions=react-server --import tsx scripts/benchmark.ts --suite standard --local");
    const script = fs.readFileSync(path.join(root, "scripts/benchmark.ts"), "utf8");
    expect(script).toMatch(/Number\(arg\("concurrency"\)\) \|\| \(local \? 1 : 5\)/);
    expect(script).toMatch(/const publish = process\.argv\.includes\("--publish"\) && !local && suite !== "standard";/);
    expect(script).toMatch(/if \(!local && \(suite === "gate" \|\| suite === "full"\)/);
    expect(script).toContain("Set VERIFY_SANDBOX=local (or cloudrun) in .env");
    // the benchmark never reads or writes the studio database (it keeps costs in memory)
    for (const f of ["scripts/benchmark.ts", "lib/benchmark-runner.ts", "lib/benchmark.ts", "benchmarks/prompts.ts"]) expect(fs.readFileSync(path.join(root, f), "utf8"), f).not.toMatch(/@\/lib\/db["']/);
  });
});
