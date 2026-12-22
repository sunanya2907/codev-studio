// The public benchmark (see benchmarks/prompts.ts and README "Public benchmark"). Run by .github/workflows/benchmark.yml:
//   node --conditions=react-server --import tsx scripts/benchmark.ts --suite pilot|gate|full [--concurrency 5] [--publish]
// Needs the AI keys and a real sandbox (VERIFY_SANDBOX=cloudrun + its settings), NOT the studio database: nothing is charged to
// any user. --publish sends the run to BENCHMARK_URL/api/benchmark with BENCHMARK_SECRET (shown on /benchmark).
// Exit code 1 when a gate or full run regressed against the previous run of the same suite, or could not be judged.
import fs from "node:fs";
import path from "node:path";
import { createRouter } from "@/lib/ai/router";
import { geminiAdapter } from "@/lib/ai/gemini";
import { anthropicAdapter } from "@/lib/ai/anthropic";
import { openaiAdapter } from "@/lib/ai/openai";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { verifyAndRepair } from "@/lib/build/verify-loop";
import { browserEnforced } from "@/lib/build/browser";
import { meterSandbox } from "@/lib/build/metered-sandbox";
import { sandboxFromEnv } from "@/lib/sandbox";
import { compareRuns, type BenchSummary } from "@/lib/benchmark";
import { CostCollector, runBenchmark, runMarkdown } from "@/lib/benchmark-runner";
import { suitePrompts, type BenchSuite } from "@/benchmarks/prompts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const suite = (arg("suite") ?? "gate") as BenchSuite;
  if (!["pilot", "gate", "full"].includes(suite)) throw new Error(`--suite must be pilot, gate or full (got ${suite}).`);
  const only = arg("only")?.split(",").map((s) => s.trim()).filter(Boolean);
  const prompts = suitePrompts(suite).filter((p) => !only?.length || only.includes(p.id));
  const concurrency = Math.max(1, Math.min(10, Number(arg("concurrency")) || 5));
  const publish = process.argv.includes("--publish");
  const base = (process.env.BENCHMARK_URL || "").replace(/\/+$/, "");

  const selected = sandboxFromEnv();
  if (!selected.sandbox) throw new Error(`The benchmark needs a real sandbox. ${selected.problems.join(" ") || "Set VERIFY_SANDBOX=cloudrun and its settings."}`);
  const collector = new CostCollector();
  const sandbox = meterSandbox(selected.sandbox, selected.mode, collector.sandboxRun);
  const quiet = { log() {}, warn() {}, error: console.error };
  const router = createRouter({ adapters: [geminiAdapter, anthropicAdapter, openaiAdapter], env: () => process.env, onCall: collector.aiCall, log: quiet });
  if (!router.configured()) throw new Error("No AI provider is configured (GEMINI_API_KEY, ANTHROPIC_API_KEY or OPENAI_API_KEY + OPENAI_MODEL).");

  console.log(`Benchmark ${suite}: ${prompts.length} builds, ${concurrency} at a time, sandbox ${selected.mode}, models ${router.chainFor().map((e) => `${e.provider}:${e.model}`).join(" > ")}`);
  const startedAt = new Date();
  const { records, summary } = await runBenchmark(prompts, {
    generate: router.generateText,
    pipeline: runBuildPipeline,
    verify: (i) => verifyAndRepair({ spec: i.spec, parts: i.parts }, { sandbox, callAI: i.callAI, emit: () => {}, deadline: i.deadline, maxRepairs: Number(process.env.VERIFY_MAX_REPAIRS) || undefined, browserEnforce: browserEnforced() }),
    collector,
    env: process.env,
    concurrency,
    buildMaxMs: (Number(process.env.BUILD_MAX_MINUTES) || 40) * 60_000,
    log: quiet,
    onRecord: (r, done, total) => console.log(`[${done}/${total}] ${r.id}: ${r.status}, compiled first try ${r.compiledFirstTry}, ${r.repairs} repairs, ${(r.msTotal / 60000).toFixed(1)} min, $${r.cost.totalUsd.toFixed(3)}${r.error ? ` (${r.error})` : ""}`),
  });
  const finishedAt = new Date();

  // the previous run of the same suite, from the studio (public endpoint)
  let baseline: BenchSummary | null = null;
  if (base) {
    try {
      const res = await fetch(`${base}/api/benchmark?suite=${suite}&baseline=1`, { headers: { "user-agent": "Build_Core-benchmark" }, signal: AbortSignal.timeout(20_000) });
      baseline = res.ok ? (((await res.json()) as { baseline?: { summary?: BenchSummary } | null }).baseline?.summary ?? null) : null;
    } catch (e) {
      console.error("Could not read the baseline:", (e as Error).message);
    }
  }
  const verdict = compareRuns(summary, baseline);
  const md = runMarkdown(suite, summary, verdict, records);
  console.log("\n" + md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");

  const run = {
    suite, verdict: verdict.verdict, regressions: verdict.regressions, summary, records,
    commit: process.env.GITHUB_SHA ?? null, ref: process.env.GITHUB_REF_NAME ?? null, event: process.env.GITHUB_EVENT_NAME ?? "local",
    startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(),
  };
  const out = arg("out") ?? path.join("benchmark-results", `${startedAt.toISOString().replace(/[:.]/g, "-")}-${suite}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(run, null, 2));
  console.log(`Saved ${out}`);

  if (publish) {
    if (!base || !process.env.BENCHMARK_SECRET) throw new Error("--publish needs BENCHMARK_URL and BENCHMARK_SECRET.");
    const res = await fetch(`${base}/api/benchmark`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.BENCHMARK_SECRET}`, "user-agent": "Build_Core-benchmark" },
      body: JSON.stringify(run),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Publishing failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    console.log(`Published to ${base}/benchmark`);
  }

  // a release (gate) or the monthly run (full) must not regress; the pilot only measures
  if (suite !== "pilot" && (verdict.verdict === "regressed" || verdict.verdict === "inconclusive")) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
