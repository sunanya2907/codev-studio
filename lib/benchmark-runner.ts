// Runs the benchmark's builds: the same pipeline and the same compile-run-repair check as a paying customer's build (PRO tier),
// a few at a time, each in its own cost scope so its AI calls and sandbox runs are counted for it alone. No studio database,
// no user, no tokens charged. The real wiring (AI providers, Cloud Run) is in scripts/benchmark.ts; tests pass fakes.
import { makeCallAI, type CallAI, type GenerateFn } from "@/lib/build/ai-call";
import type { Parts } from "@/lib/build/fixes";
import type { PipelineInput, PipelineDeps, PipelineResult } from "@/lib/build/pipeline";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import type { CallRecord } from "@/lib/ai/router";
import type { SandboxRunRecord } from "@/lib/build/metered-sandbox";
import { currentCostScope, withCostScope } from "@/lib/cost-scope";
import { summarizeCosts, type AiCallRecord, type Env, type SandboxRecord } from "@/lib/costs";
import { measureBuild, summarizeRun, type BenchRecord, type BenchSummary } from "@/lib/benchmark";
import type { BenchPrompt } from "@/benchmarks/prompts";

/** Keeps every AI call and sandbox run of the run in memory, by build. */
export class CostCollector {
  private calls = new Map<string, AiCallRecord[]>();
  private runs = new Map<string, SandboxRecord[]>();
  private add<T>(m: Map<string, T[]>, v: T) {
    const id = currentCostScope().historyId ?? "";
    m.set(id, [...(m.get(id) ?? []), v]);
  }
  /** for the AI router's onCall */
  aiCall = (r: CallRecord) => this.add(this.calls, { model: r.model, ok: r.ok, tokensIn: r.tokensIn ?? 0, tokensOut: r.tokensOut ?? 0, ms: r.ms, createdAt: new Date() });
  /** for meterSandbox */
  sandboxRun = (r: SandboxRunRecord) => this.add(this.runs, { mode: r.mode, ms: r.ms, ok: r.ok, createdAt: new Date() });
  costOf(buildId: string, env: Env = {}) {
    return summarizeCosts(this.calls.get(buildId) ?? [], this.runs.get(buildId) ?? [], env);
  }
}

export type BenchDeps = {
  generate: GenerateFn;
  pipeline: (input: PipelineInput, deps: PipelineDeps) => Promise<PipelineResult>;
  verify: (input: { spec: string; parts: Parts; callAI: CallAI; deadline: number }) => Promise<VerifyOutcome>;
  collector: CostCollector;
  env?: Env;
  now?: () => number;
  /** time budget of one build (production: BUILD_MAX_MINUTES, 40) */
  buildMaxMs?: number;
  concurrency?: number;
  log?: Pick<Console, "log" | "error">;
  onRecord?: (r: BenchRecord, done: number, total: number) => void;
};

export async function runOne(p: BenchPrompt, deps: BenchDeps): Promise<BenchRecord> {
  const now = deps.now ?? Date.now;
  const buildId = `bench-${p.id}`;
  return withCostScope({ historyId: buildId, jobId: buildId }, async () => {
    const started = now();
    const deadline = started + (deps.buildMaxMs ?? 40 * 60_000);
    const { callAI } = makeCallAI({ generate: deps.generate, deadline, userId: "benchmark", purpose: "build" });
    let outcome: VerifyOutcome | null = null;
    let error: unknown;
    let msToVerified: number | null = null;
    try {
      const result = await deps.pipeline({ buildId, prompt: p.prompt, tier: "PRO", deadline, ...(p.kind ? { kind: p.kind } : {}) }, { callAI, emit: () => {}, log: deps.log ?? { log() {}, error() {} } });
      outcome = await deps.verify({ spec: result.spec, parts: { frontend: result.frontend, backend: result.backend, database: result.database }, callAI, deadline });
      msToVerified = now() - started;
    } catch (e) {
      error = e;
    }
    return measureBuild({ id: p.id, category: p.category, outcome, error, msTotal: now() - started, msToVerified, cost: deps.collector.costOf(buildId, deps.env) });
  });
}

/** Every prompt, `concurrency` at a time; results in the prompts' order. */
export async function runBenchmark(prompts: BenchPrompt[], deps: BenchDeps): Promise<{ records: BenchRecord[]; summary: BenchSummary }> {
  const records: BenchRecord[] = new Array(prompts.length);
  let next = 0;
  let done = 0;
  const lane = async () => {
    while (next < prompts.length) {
      const i = next++;
      records[i] = await runOne(prompts[i], deps);
      deps.onRecord?.(records[i], ++done, prompts.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(deps.concurrency ?? 5, prompts.length)) }, lane));
  return { records, summary: summarizeRun(records) };
}

/** The run as Markdown (the GitHub job summary and the log). */
export function runMarkdown(suite: string, summary: BenchSummary, verdict: { verdict: string; regressions: string[]; notes: string[] }, records: BenchRecord[]): string {
  const yes = (b: boolean | null) => (b === null ? "-" : b ? "yes" : "no");
  return [
    `## Build_Core benchmark: ${suite} (${summary.builds} builds)`,
    "",
    `**Verdict: ${verdict.verdict}**`,
    ...verdict.regressions.map((r) => `- ${r}`),
    ...verdict.notes.map((n) => `- ${n}`),
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Passed on the first try (no repairs) | ${summary.workingFirstTryPct}% of ${summary.judged} |`,
    `| Compiled on the first try | ${summary.compiledFirstTryPct}% of ${summary.judged} |`,
    `| All journeys passed on the first try | ${summary.journeysFirstTryPct}% |`,
    `| Delivered as a working site | ${summary.deliveredPct}% (${summary.delivered}/${summary.builds}) |`,
    `| Repair rounds per build | ${summary.avgRepairs} |`,
    `| Security findings per build | ${summary.securityFindingsPerBuild} (${summary.securityBlocked} blocked) |`,
    `| Median time to a working site | ${summary.medianMinutesToWorking ?? "-"} min |`,
    `| AI tokens / sandbox minutes per build | ${summary.avgTokensPerBuild} / ${summary.avgSandboxMinutes} |`,
    `| Cost per build (average / median) | $${summary.avgCostUsd} / $${summary.medianCostUsd} |`,
    `| Cost of this run | $${summary.totalCostUsd}${summary.unpricedModels.length ? ` (no price for ${summary.unpricedModels.join(", ")})` : ""} |`,
    "",
    "| Prompt | Status | Passed 1st | Compiled 1st | Journeys 1st | Repairs | Minutes | Cost |",
    "|---|---|---|---|---|---|---|---|",
    ...records.map((r) => `| ${r.id} | ${r.status} | ${yes(r.workingFirstTry)} | ${yes(r.compiledFirstTry)} | ${yes(r.journeysFirstTry)} | ${r.repairs} | ${(r.msTotal / 60000).toFixed(1)} | $${r.cost.totalUsd.toFixed(3)} |`),
  ].join("\n");
}
