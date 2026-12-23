// The public benchmark's numbers: what is measured for one build, the totals of a run, and the comparison with the previous
// run that decides whether a release may go out. Pure functions (no database, no network): scripts/benchmark.ts runs the builds,
// /benchmark shows the results, tests/benchmark.test.ts checks every rule here.
import type { RoundRecord, VerifyOutcome } from "@/lib/build/verify-loop";
import type { CostSummary } from "@/lib/costs";

export type BenchStatus = VerifyOutcome["status"] | "error";

export type BenchRecord = {
  id: string;
  category: string;
  /** passed = delivered as a working site; unfixed = still failing after the last repair; infrastructure / timeout / error = not the code's fault, or no answer */
  status: BenchStatus;
  error?: string;
  /** null when the build never reached the sandbox (it cannot be judged) */
  compiledFirstTry: boolean | null;
  journeysFirstTry: boolean | null;
  workingFirstTry: boolean | null;
  /** quick fixes before any sandbox time (a leaked key, accessibility attributes) */
  preChecks: number;
  /** repair rounds after the first sandbox check */
  repairs: number;
  sandboxRuns: number;
  security: { blocked: boolean; probeFailures: number; auditHighCritical: number; secrets: number; findings: number } | null;
  journeys: { passed: number; failed: number } | null;
  /** from the start of the build to the passing check; null when it never passed */
  msToWorking: number | null;
  msTotal: number;
  cost: { totalUsd: number; aiUsd: number; sandboxUsd: number; tokensIn: number; tokensOut: number; aiCalls: number; sandboxMs: number; unpricedModels: string[] };
};

const PRE_CHECKS = new Set(["secrets", "accessibility", "phone"]);
const stepOk = (r: RoundRecord | undefined, name: string) => r?.steps.find((s) => s.name === name)?.status === "ok";

/** The numbers of one build, from the verify loop's outcome (or the error that stopped it). */
export function measureBuild(input: {
  id: string;
  category: string;
  outcome: VerifyOutcome | null;
  error?: unknown;
  msTotal: number;
  /** ms from the build's start until the verify loop finished */
  msToVerified: number | null;
  cost: CostSummary;
}): BenchRecord {
  const o = input.outcome;
  const rounds = o?.rounds ?? [];
  const sandboxRounds = rounds.filter((r) => !(r.steps.length === 1 && PRE_CHECKS.has(r.steps[0].name)));
  const first = sandboxRounds[0];
  const s = o?.security ?? null;
  const security = s
    ? (() => {
        const auditHighCritical = s.audit ? s.audit.counts.critical + s.audit.counts.high : 0;
        return { blocked: s.blocked, probeFailures: s.probes.failed, auditHighCritical, secrets: s.secrets.blocking, findings: s.probes.failed + auditHighCritical + s.secrets.blocking };
      })()
    : null;
  return {
    id: input.id,
    category: input.category,
    status: o ? o.status : "error",
    ...(input.error ? { error: String(input.error instanceof Error ? input.error.message : input.error).slice(0, 300) } : {}),
    compiledFirstTry: first ? stepOk(first, "typecheck") && stepOk(first, "build") : null,
    journeysFirstTry: first ? stepOk(first, "journeys") : null,
    workingFirstTry: first ? first.ok : null,
    preChecks: rounds.length - sandboxRounds.length,
    repairs: Math.max(0, sandboxRounds.length - 1),
    sandboxRuns: sandboxRounds.length,
    security,
    journeys: o?.journeys ? { passed: o.journeys.passed, failed: o.journeys.failed } : null,
    msToWorking: o?.status === "passed" ? input.msToVerified : null,
    msTotal: input.msTotal,
    cost: {
      totalUsd: input.cost.totalUsd,
      aiUsd: input.cost.ai.usd,
      sandboxUsd: input.cost.sandbox.usd,
      tokensIn: input.cost.ai.tokensIn,
      tokensOut: input.cost.ai.tokensOut,
      aiCalls: input.cost.ai.calls,
      sandboxMs: input.cost.sandbox.ms,
      unpricedModels: input.cost.ai.unpricedModels,
    },
  };
}

export type BenchSummary = {
  builds: number;
  /** builds that reached the sandbox: the first-try percentages are of these */
  judged: number;
  delivered: number;
  notJudged: number;
  compiledFirstTryPct: number;
  journeysFirstTryPct: number;
  workingFirstTryPct: number;
  deliveredPct: number;
  avgRepairs: number;
  securityFindingsPerBuild: number;
  securityBlocked: number;
  medianMinutesToWorking: number | null;
  /** what the studio controls: the release check compares these, not dollars (provider prices change on their own) */
  avgTokensPerBuild: number;
  avgSandboxMinutes: number;
  avgCostUsd: number;
  medianCostUsd: number;
  totalCostUsd: number;
  unpricedModels: string[];
};

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : 0);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

export function summarizeRun(records: BenchRecord[]): BenchSummary {
  const judged = records.filter((r) => r.compiledFirstTry !== null);
  const working = records.filter((r) => r.msToWorking !== null).map((r) => r.msToWorking as number);
  const costs = records.map((r) => r.cost.totalUsd);
  return {
    builds: records.length,
    judged: judged.length,
    delivered: records.filter((r) => r.status === "passed").length,
    notJudged: records.length - judged.length,
    compiledFirstTryPct: pct(judged.filter((r) => r.compiledFirstTry).length, judged.length),
    journeysFirstTryPct: pct(judged.filter((r) => r.journeysFirstTry).length, judged.length),
    workingFirstTryPct: pct(judged.filter((r) => r.workingFirstTry).length, judged.length),
    deliveredPct: pct(records.filter((r) => r.status === "passed").length, records.length),
    avgRepairs: r2(avg(judged.map((r) => r.repairs))),
    securityFindingsPerBuild: r2(avg(judged.map((r) => r.security?.findings ?? 0))),
    securityBlocked: records.filter((r) => r.security?.blocked).length,
    medianMinutesToWorking: working.length ? Math.round((median(working) / 60000) * 10) / 10 : null,
    avgTokensPerBuild: Math.round(avg(records.map((r) => r.cost.tokensIn + r.cost.tokensOut))),
    avgSandboxMinutes: Math.round((avg(records.map((r) => r.cost.sandboxMs)) / 60000) * 10) / 10,
    avgCostUsd: r4(avg(costs)),
    medianCostUsd: r4(median(costs)),
    totalCostUsd: r4(costs.reduce((a, b) => a + b, 0)),
    unpricedModels: [...new Set(records.flatMap((r) => r.cost.unpricedModels))],
  };
}

export type Verdict = "pass" | "regressed" | "inconclusive" | "no-baseline";

/**
 * Tolerances: AI output varies from run to run, so a small run is only trusted with large changes. These were set from the
 * noise of a binomial rate: about ±15 points for 10 builds, ±7 points for 50.
 */
export function tolerances(builds: number) {
  const small = builds < 30;
  return {
    pctDrop: small ? 20 : 8, // points
    repairsUp: small ? 1 : 0.5, // repair rounds per build
    securityUp: small ? 1 : 0.5, // findings per build
    timeUp: small ? 0.5 : 0.3, // +50% / +30% median minutes to a working site
    usageUp: small ? 0.5 : 0.25, // +50% / +25% AI tokens or sandbox minutes per build
  };
}

/**
 * Release rule: the run must not be clearly worse than the previous run of the same suite. Too many builds that never reached
 * the sandbox (provider or sandbox outages) make the run inconclusive: it neither passes nor fails a release by itself.
 */
export function compareRuns(current: BenchSummary, baseline: BenchSummary | null): { verdict: Verdict; regressions: string[]; notes: string[] } {
  const notes: string[] = [];
  if (current.builds === 0 || current.judged < Math.ceil(current.builds * 0.7)) {
    return { verdict: "inconclusive", regressions: [], notes: [`Only ${current.judged} of ${current.builds} builds reached the sandbox (provider or sandbox problems). Run it again.`] };
  }
  if (!baseline) return { verdict: "no-baseline", regressions: [], notes: ["No earlier run of this suite: this run becomes the baseline."] };
  const t = tolerances(current.builds);
  const regressions: string[] = [];
  const drop = (label: string, now: number, before: number) => {
    if (before - now > t.pctDrop) regressions.push(`${label} fell from ${before}% to ${now}% (more than ${t.pctDrop} points).`);
  };
  drop("Compiled on the first try", current.compiledFirstTryPct, baseline.compiledFirstTryPct);
  drop("All journeys passed on the first try", current.journeysFirstTryPct, baseline.journeysFirstTryPct);
  drop("Delivered as a working site", current.deliveredPct, baseline.deliveredPct);
  if (current.avgRepairs - baseline.avgRepairs > t.repairsUp) regressions.push(`Repair rounds per build rose from ${baseline.avgRepairs} to ${current.avgRepairs}.`);
  if (current.securityFindingsPerBuild - baseline.securityFindingsPerBuild > t.securityUp) regressions.push(`Security findings per build rose from ${baseline.securityFindingsPerBuild} to ${current.securityFindingsPerBuild}.`);
  if (current.securityBlocked > baseline.securityBlocked) regressions.push(`${current.securityBlocked} build(s) were blocked by the security gate (before: ${baseline.securityBlocked}).`);
  if (current.medianMinutesToWorking !== null && baseline.medianMinutesToWorking !== null && baseline.medianMinutesToWorking > 0 && current.medianMinutesToWorking > baseline.medianMinutesToWorking * (1 + t.timeUp)) {
    regressions.push(`Median time to a working site rose from ${baseline.medianMinutesToWorking} to ${current.medianMinutesToWorking} minutes.`);
  }
  // usage, not dollars: Gemini Flash doubles its price on 2027-01-01 without any change in the studio
  if (baseline.avgTokensPerBuild > 0 && current.avgTokensPerBuild > baseline.avgTokensPerBuild * (1 + t.usageUp)) {
    regressions.push(`AI tokens per build rose from ${baseline.avgTokensPerBuild} to ${current.avgTokensPerBuild}.`);
  }
  if (baseline.avgSandboxMinutes > 0 && current.avgSandboxMinutes > baseline.avgSandboxMinutes * (1 + t.usageUp)) {
    regressions.push(`Sandbox minutes per build rose from ${baseline.avgSandboxMinutes} to ${current.avgSandboxMinutes}.`);
  }
  if (baseline.avgCostUsd > 0 && current.avgCostUsd > baseline.avgCostUsd * (1 + t.usageUp)) {
    notes.push(`The average cost per build rose from $${baseline.avgCostUsd} to $${current.avgCostUsd}. It does not block a release by itself: provider prices change too.`);
  }
  return { verdict: regressions.length ? "regressed" : "pass", regressions, notes };
}
