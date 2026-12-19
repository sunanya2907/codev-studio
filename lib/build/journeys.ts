// What the studio keeps of the user journeys (sandbox/journeys.mjs): a compact summary for the "done" event, the saved build
// and the reports. The journeys themselves run inside the sandbox; failing critical / high journeys already failed the check
// (and went to the Fixer), so a DONE build has none: what remains here are medium warnings and the proof of what passed.
import type { JourneyCheck, RunnerReport } from "@/lib/build/verify-types";

export type JourneySummary = {
  /** false = the build was checked without a database, so no journey could run (development machines only). */
  tested: boolean;
  passed: number;
  failed: number;
  skipped: number;
  /** ids of failed medium / low journeys: reported, not blocking */
  warnings: string[];
  /** every check with its verdict (evidence shortened), for the report */
  checks: JourneyCheck[];
};

const MAX_EVIDENCE = 400;

export function journeySummary(report: RunnerReport | null): JourneySummary | null {
  if (!report) return null;
  const list = report.journeys ?? [];
  // the security probes hold the logged-in attacks (IDOR, price tampering ...): they are part of the journey run's proof
  const attacks = (report.security?.probes ?? []).filter((p) => p.group === "journey");
  const all = [...list, ...attacks];
  const failed = all.filter((j) => j.status === "fail");
  return {
    tested: list.length > 0,
    passed: all.filter((j) => j.status === "pass").length,
    failed: failed.length,
    skipped: all.filter((j) => j.status === "skip").length,
    warnings: failed.filter((j) => j.severity !== "critical" && j.severity !== "high").map((j) => j.id),
    checks: all.map((j) => ({ ...j, ...(j.evidence ? { evidence: j.evidence.slice(0, MAX_EVIDENCE) } : {}) })),
  };
}

/** Markdown section for the QA / failure report. */
export function journeyMarkdown(s: JourneySummary | null): string {
  if (!s) return "";
  if (!s.tested) return "## User journeys\n\nNot run: this check had no database.\n";
  const icon = (st: string) => (st === "pass" ? "passed" : st === "fail" ? "**FAILED**" : "skipped");
  const rows = s.checks.map((c) => `| ${c.title} | ${c.severity} | ${icon(c.status)} | ${(c.evidence ?? "").replace(/\|/g, "/").replace(/\n/g, " ")} |`);
  return [`## User journeys and logged-in attacks`, "", `${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped. Real requests as real users against the running site and its database.`, "", "| Check | Severity | Result | Evidence |", "| --- | --- | --- | --- |", ...rows, ""].join("\n");
}
