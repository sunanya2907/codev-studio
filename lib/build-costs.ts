import "server-only";
// Cost per build, from the AI call log and the sandbox runs tagged with each build (lib/cost-scope.ts), priced by lib/costs.ts.
// Used by the admin page /admin/costs and by the benchmark (cost per build).
import { db } from "@/lib/db";
import { summarizeCosts, type AiCallRecord, type CostSummary, type Env, type SandboxRecord } from "@/lib/costs";

type Call = AiCallRecord & { historyId: string | null; jobId: string | null; purpose: string | null };
type Run = SandboxRecord & { historyId: string | null; jobId: string | null };
type Build = { id: string; userId: string; prompt: string; status: string; cost: number; createdAt: Date; verification: string | null };

export type BuildCostRow = {
  id: string;
  userId: string;
  prompt: string;
  status: string;
  tokensCharged: number;
  createdAt: string;
  repairs: number | null;
  /** the first build only (its worker job); customizations and reviews after it are in `later` */
  build: CostSummary;
  /** the first build split by what the money was spent on: the agents writing it, the Fixer repairing it, the sandbox checking it */
  stages: BuildStages;
  later: CostSummary;
  total: CostSummary;
};

export type BuildStages = { writingUsd: number; repairsUsd: number; repairCalls: number; checksUsd: number };

export type CostReport = {
  days: number;
  builds: BuildCostRow[];
  /** every AI call and sandbox run in the period, including those not tied to a build (questions, voice, prompt help) */
  period: CostSummary;
  notTiedToBuild: CostSummary;
  byPurpose: { purpose: string; usd: number; calls: number }[];
  averages: {
    doneBuilds: number;
    avgBuildUsd: number;
    medianBuildUsd: number;
    avgSandboxMinutes: number;
    avgRepairs: number | null;
    /** builds that were NOT delivered: the AI and sandbox money was spent and the tokens were refunded */
    failedBuilds: number;
    failedUsd: number;
    /** what one repair round costs on average (Fixer calls + the re-check), over builds that needed repairs; null = none did */
    repairRoundUsd: number | null;
  };
  /** every first build of the period, by what the money was spent on */
  byStage: { stage: "writing" | "repairs" | "checks"; usd: number }[];
  series: { day: string; usd: number }[];
};

const repairsOf = (verification: string | null): number | null => {
  if (!verification) return null;
  try {
    const v = JSON.parse(verification) as { repairs?: unknown };
    return typeof v.repairs === "number" ? v.repairs : null;
  } catch {
    return null;
  }
};

/** A call the Fixer made (agent "fixer" or "fixer-strong", see lib/build/ai-call.ts purpose "build/<agent>"). */
const isRepairCall = (c: { purpose: string | null }) => /\/fixer(-strong)?$/.test(c.purpose ?? "");
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** What the first build's money went to. A sandbox run after the first one is a re-check after a repair. */
function stagesOf(calls: Call[], runs: Run[], env: Env): BuildStages & { recheckUsd: number } {
  const repairs = calls.filter(isRepairCall);
  const sorted = [...runs].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return {
    writingUsd: summarizeCosts(calls.filter((c) => !isRepairCall(c)), [], env).ai.usd,
    repairsUsd: summarizeCosts(repairs, [], env).ai.usd,
    repairCalls: repairs.length,
    checksUsd: summarizeCosts([], runs, env).sandbox.usd,
    recheckUsd: summarizeCosts([], sorted.slice(1), env).sandbox.usd,
  };
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * The report from plain rows (pure, tested). `buildJobs` maps a build to its build job id, so the first build and what came
 * after it (customizations and their checks, reviews) can be told apart.
 */
export function costReport(input: { days: number; builds: Build[]; buildJobs: Map<string, string>; calls: Call[]; runs: Run[]; env?: Env; today?: Date }): CostReport {
  const env = input.env ?? {};
  const callsOf = new Map<string, Call[]>();
  const runsOf = new Map<string, Run[]>();
  for (const c of input.calls) if (c.historyId) callsOf.set(c.historyId, [...(callsOf.get(c.historyId) ?? []), c]);
  for (const r of input.runs) if (r.historyId) runsOf.set(r.historyId, [...(runsOf.get(r.historyId) ?? []), r]);

  const rechecks = new Map<string, number>();
  const builds: BuildCostRow[] = input.builds.map((b) => {
    const calls = callsOf.get(b.id) ?? [];
    const runs = runsOf.get(b.id) ?? [];
    const job = input.buildJobs.get(b.id);
    const first = (x: { jobId: string | null }) => !!job && x.jobId === job;
    const { recheckUsd, ...stages } = stagesOf(calls.filter(first), runs.filter(first), env);
    rechecks.set(b.id, recheckUsd);
    return {
      id: b.id,
      userId: b.userId,
      prompt: b.prompt.slice(0, 140),
      status: b.status,
      tokensCharged: b.cost,
      createdAt: b.createdAt.toISOString(),
      repairs: repairsOf(b.verification),
      build: summarizeCosts(calls.filter(first), runs.filter(first), env),
      stages,
      later: summarizeCosts(calls.filter((c) => !first(c)), runs.filter((r) => !first(r)), env),
      total: summarizeCosts(calls, runs, env),
    };
  });

  const known = new Set(input.builds.map((b) => b.id));
  const loose = (x: { historyId: string | null }) => !x.historyId || !known.has(x.historyId);
  const purposes = new Map<string, { usd: number; calls: number }>();
  for (const c of input.calls) {
    const key = c.historyId ? "builds" : c.purpose || "other";
    const p = purposes.get(key) ?? { usd: 0, calls: 0 };
    p.usd += summarizeCosts([c], [], env).ai.usd;
    p.calls++;
    purposes.set(key, p);
  }

  const done = builds.filter((b) => b.status === "DONE");
  const repairs = done.map((b) => b.repairs).filter((r): r is number => r !== null);
  const failed = builds.filter((b) => b.status === "FAILED");
  // one repair round = the Fixer's calls of that round + the check after it, over every build (done or failed) that had repairs
  const repaired = builds.filter((b) => (b.repairs ?? 0) > 0);
  const rounds = repaired.reduce((s, b) => s + (b.repairs ?? 0), 0);
  const repairMoney = repaired.reduce((s, b) => s + b.stages.repairsUsd + (rechecks.get(b.id) ?? 0), 0);

  const today = input.today ?? new Date();
  const series: { day: string; usd: number }[] = [];
  for (let i = input.days - 1; i >= 0; i--) series.push({ day: new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10), usd: 0 });
  const at = new Map(series.map((s, i) => [s.day, i]));
  for (const c of input.calls) {
    const i = at.get(c.createdAt.toISOString().slice(0, 10));
    if (i !== undefined) series[i].usd += summarizeCosts([c], [], env).ai.usd;
  }
  for (const r of input.runs) {
    const i = at.get(r.createdAt.toISOString().slice(0, 10));
    if (i !== undefined) series[i].usd += summarizeCosts([], [r], env).sandbox.usd;
  }

  return {
    days: input.days,
    builds,
    period: summarizeCosts(input.calls, input.runs, env),
    notTiedToBuild: summarizeCosts(input.calls.filter(loose), input.runs.filter(loose), env),
    byPurpose: [...purposes.entries()].map(([purpose, p]) => ({ purpose, usd: Math.round(p.usd * 1e6) / 1e6, calls: p.calls })).sort((a, b) => b.usd - a.usd),
    averages: {
      doneBuilds: done.length,
      avgBuildUsd: done.length ? done.reduce((s, b) => s + b.build.totalUsd, 0) / done.length : 0,
      medianBuildUsd: median(done.map((b) => b.build.totalUsd)),
      avgSandboxMinutes: done.length ? done.reduce((s, b) => s + b.build.sandbox.ms, 0) / done.length / 60000 : 0,
      avgRepairs: repairs.length ? repairs.reduce((s, r) => s + r, 0) / repairs.length : null,
      failedBuilds: failed.length,
      failedUsd: r6(failed.reduce((s, b) => s + b.build.totalUsd, 0)),
      repairRoundUsd: rounds ? r6(repairMoney / rounds) : null,
    },
    byStage: [
      { stage: "writing" as const, usd: r6(builds.reduce((s, b) => s + b.stages.writingUsd, 0)) },
      { stage: "repairs" as const, usd: r6(builds.reduce((s, b) => s + b.stages.repairsUsd, 0)) },
      { stage: "checks" as const, usd: r6(builds.reduce((s, b) => s + b.stages.checksUsd, 0)) },
    ],
    series: series.map((s) => ({ ...s, usd: Math.round(s.usd * 1e6) / 1e6 })),
  };
}

/** The last `days` days from the studio database (at most `limit` builds listed; the totals cover everything). */
export async function loadCostReport(days = 30, limit = 100): Promise<CostReport> {
  const since = new Date(Date.now() - days * 86400000);
  const [builds, calls, runs] = await Promise.all([
    db.generationHistory.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, userId: true, prompt: true, status: true, cost: true, createdAt: true, verification: true },
    }),
    db.aiCallLog.findMany({
      where: { createdAt: { gte: since } },
      select: { model: true, ok: true, tokensIn: true, tokensOut: true, ms: true, createdAt: true, historyId: true, jobId: true, purpose: true },
    }),
    db.sandboxRun.findMany({ where: { createdAt: { gte: since } }, select: { mode: true, ms: true, ok: true, createdAt: true, historyId: true, jobId: true } }),
  ]);
  const jobs = await db.buildJob.findMany({ where: { historyId: { in: builds.map((b) => b.id) } }, select: { id: true, historyId: true } });
  return costReport({ days, builds, buildJobs: new Map(jobs.map((j) => [j.historyId, j.id])), calls, runs, env: process.env });
}

/** One build's cost (the benchmark records this for every build it runs). */
export async function costOfBuild(historyId: string): Promise<{ build: CostSummary; total: CostSummary }> {
  const [calls, runs, job] = await Promise.all([
    db.aiCallLog.findMany({ where: { historyId }, select: { model: true, ok: true, tokensIn: true, tokensOut: true, ms: true, createdAt: true, jobId: true } }),
    db.sandboxRun.findMany({ where: { historyId }, select: { mode: true, ms: true, ok: true, createdAt: true, jobId: true } }),
    db.buildJob.findUnique({ where: { historyId }, select: { id: true } }),
  ]);
  const first = (x: { jobId: string | null }) => !!job && x.jobId === job.id;
  return { build: summarizeCosts(calls.filter(first), runs.filter(first), process.env), total: summarizeCosts(calls, runs, process.env) };
}
