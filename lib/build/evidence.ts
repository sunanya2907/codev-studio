// The details behind a build's verdict, kept with the build so its test and security reports can show the proof (lib/docs): every
// sandbox step with its time, every attack probe with its evidence, the dependency findings and what each repair round changed.
// Summaries alone (counts) are not proof. Kept small: evidence texts are shortened, lists capped (about 20 KB per build).
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import type { SecurityProbe } from "@/lib/build/verify-types";

export type VerifyEvidence = {
  runner: { node: string; durationMs: number; files: number } | null;
  steps: { name: string; status: string; ms: number; reason?: string }[];
  pages: { route: string; kind: "page" | "api"; status: number; ok: boolean }[];
  probes: SecurityProbe[];
  dependencies: { package: string; id: string; severity: string; title: string; direct: boolean }[];
  rounds: { round: number; ok: boolean; errors: number; ms: number; failedSteps: string[]; fixed: string[] }[];
};

const clip = (s: string | undefined, n: number) => (s ? (s.length > n ? s.slice(0, n - 1) + "…" : s) : undefined);

export function evidenceOf(o: Pick<VerifyOutcome, "report" | "rounds">): VerifyEvidence {
  const r = o.report;
  return {
    runner: r ? { node: r.node, durationMs: r.durationMs, files: r.files } : null,
    steps: (r?.steps ?? []).map((s) => ({ name: s.name, status: s.status, ms: s.ms, ...(s.reason ? { reason: clip(s.reason, 200) } : {}) })),
    pages: (r?.pages ?? []).slice(0, 60),
    probes: (r?.security?.probes ?? []).slice(0, 80).map((p) => ({ ...p, evidence: clip(p.evidence, 300) })),
    dependencies: (r?.security?.audit?.findings ?? [])
      .slice(0, 25)
      .map((f) => ({ package: f.package, id: f.id, severity: f.severity, title: clip(f.title, 160) ?? "", direct: f.directDependency })),
    rounds: o.rounds.map((x) => ({ round: x.round, ok: x.ok, errors: x.errors, ms: x.ms, failedSteps: x.steps.filter((s) => s.status === "failed").map((s) => s.name), fixed: x.fixed.slice(0, 15) })),
  };
}
