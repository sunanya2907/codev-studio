// The security gate: one verdict over everything the sandbox and the scanners found.
// "blocked" means: do NOT publish this build (Phase 3's one-click deploy refuses it, and the editor shows the reasons).
import { evaluateAudit, type AllowEntry } from "@/lib/build/security/audit";
import { blockingSecrets, type SecretFinding } from "@/lib/build/security/secrets";
import type { RunnerReport } from "@/lib/build/verify-types";

export type SecuritySummary = {
  probes: { passed: number; failed: number; skipped: number; /** failures of medium / low severity: reported, not blocking */ warnings: string[] };
  audit: { counts: { critical: number; high: number; moderate: number; low: number }; blocking: number; accepted: number } | null;
  secrets: { blocking: number; testKeys: number };
  blocked: boolean;
  reasons: string[];
};

export function securitySummary(report: RunnerReport | null, secrets: SecretFinding[] = [], allow?: AllowEntry[], now?: Date): SecuritySummary {
  const probes = report?.security?.probes ?? [];
  const failedProbes = probes.filter((p) => p.status === "fail");
  const failedBlocking = failedProbes.filter((p) => p.severity === "critical" || p.severity === "high");
  const verdict = report?.security?.audit ? evaluateAudit(report.security.audit, allow, now) : null;
  const blockingSecretsFound = blockingSecrets(secrets);

  const reasons: string[] = [];
  for (const p of failedBlocking) reasons.push(`[${p.severity}] ${p.title}${p.route ? ` (${p.route})` : ""}`);
  for (const s of blockingSecretsFound) reasons.push(`Hardcoded secret in ${s.file}:${s.line} (${s.rule})`);
  for (const b of verdict?.blocking ?? []) reasons.push(`Dependency ${b.package} ${b.id} [${b.severity}]: ${b.why}`);
  if (!report?.security) reasons.push("The build was not security-tested (no probe results).");
  // with a database the logged-in attacks (IDOR, price tampering ...) must have run: their absence is not a pass
  const hadDatabase = report?.steps?.some((s) => s.name === "db-push" && s.status === "ok");
  if (report?.security && hadDatabase && !report.journeys?.length) reasons.push("The build was not journey-tested (no logged-in attack results).");

  // the same for the real browser, but only when this sandbox HAS one (older images do not) and failures count (BROWSER_ENFORCE)
  if (report?.security && hadDatabase && report.browserCapable && report.browserEnforced !== false) {
    const judged = (report.browser ?? []).filter((c) => c.status !== "skip");
    if (!judged.length) reasons.push("The build was not browser-tested (no browser results).");
    for (const c of judged) if (c.status === "fail" && (c.severity === "critical" || c.severity === "high")) reasons.push(`[${c.severity}] Browser: ${c.title}${c.route ? ` (${c.route})` : ""}`);
  }

  return {
    probes: {
      passed: probes.filter((p) => p.status === "pass").length,
      failed: failedProbes.length,
      skipped: probes.filter((p) => p.status === "skip").length,
      warnings: failedProbes.filter((p) => p.severity !== "critical" && p.severity !== "high").map((p) => p.id),
    },
    audit: verdict ? { counts: verdict.counts, blocking: verdict.blocking.length, accepted: verdict.accepted.length } : null,
    secrets: { blocking: blockingSecretsFound.length, testKeys: secrets.length - blockingSecretsFound.length },
    blocked: reasons.length > 0,
    reasons,
  };
}
