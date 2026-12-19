// Dependency audit verdict: `npm audit` of the generated project's (exactly pinned) packages, judged against security/audit-allowlist.json.
// High and critical advisories BLOCK publishing unless the allowlist accepts them (with a reason, a mitigation and a review date).
// The allowlist is the place where "we know, and here is why it is acceptable for now" is written down; an expired entry blocks again.
import allowlistFile from "@/security/audit-allowlist.json";
import type { AuditFinding, SecurityReport } from "@/lib/build/verify-types";

export type AllowEntry = { id: string; package?: string; severity?: string; title?: string; reason: string; mitigation?: string; reviewBy: string };

export type AuditVerdict = {
  counts: { critical: number; high: number; moderate: number; low: number };
  /** Not accepted: these block publishing. */
  blocking: (AuditFinding & { why: string })[];
  accepted: (AuditFinding & { reason: string; reviewBy: string })[];
};

export const AUDIT_ALLOWLIST: AllowEntry[] = (allowlistFile as { entries: AllowEntry[] }).entries;

export function evaluateAudit(audit: SecurityReport["audit"], allow: AllowEntry[] = AUDIT_ALLOWLIST, now: Date = new Date()): AuditVerdict {
  const verdict: AuditVerdict = { counts: audit?.counts ?? { critical: 0, high: 0, moderate: 0, low: 0 }, blocking: [], accepted: [] };
  for (const f of audit?.findings ?? []) {
    if (f.severity !== "high" && f.severity !== "critical") continue; // moderate / low are reported in the counts only
    const entry = allow.find((e) => e.id === f.id && (!e.package || e.package === f.package));
    if (!entry) verdict.blocking.push({ ...f, why: "not on the accepted list" });
    else if (new Date(entry.reviewBy).getTime() < now.getTime()) verdict.blocking.push({ ...f, why: `the acceptance expired on ${entry.reviewBy}: review it` });
    else verdict.accepted.push({ ...f, reason: entry.reason, reviewBy: entry.reviewBy });
  }
  return verdict;
}

/** Allowlist entries that no longer match any finding (the advisory was fixed or the package changed): tidy them up. */
export function staleAllowlistEntries(audit: SecurityReport["audit"], allow: AllowEntry[] = AUDIT_ALLOWLIST): AllowEntry[] {
  const ids = new Set((audit?.findings ?? []).map((f) => f.id));
  return allow.filter((e) => !ids.has(e.id));
}
