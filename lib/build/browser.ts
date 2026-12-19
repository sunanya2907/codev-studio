// What the studio keeps of the browser checks (sandbox/browser.mjs): a compact summary for the "done" event, the saved build and
// the reports, and the screenshots of failed checks (failed drafts only).
import type { BrowserCheck, BrowserShot, RunnerReport } from "@/lib/build/verify-types";

export type BrowserSummary = {
  /** false = no browser check gave a result (no database, or this sandbox has no Chromium). */
  tested: boolean;
  /** false = report only (BROWSER_ENFORCE=0): failures are listed but did not fail the check or block the build. */
  enforced: boolean;
  passed: number;
  failed: number;
  skipped: number;
  /** ids of failures that did not block: medium / low ones, and all of them in report-only mode */
  warnings: string[];
  checks: BrowserCheck[];
};

const MAX_EVIDENCE = 400;
export const MAX_SHOTS = 6;
export const MAX_SHOT_CHARS = 400_000; // all screenshots of one build together (base64 text)

/** BROWSER_ENFORCE: "0" = report only. Anything else, or not set = failures count. */
export const browserEnforced = (env: Record<string, string | undefined> = process.env): boolean => (env.BROWSER_ENFORCE ?? "1").trim() !== "0";

const isHigh = (c: BrowserCheck) => c.severity === "critical" || c.severity === "high";

export function browserSummary(report: RunnerReport | null): BrowserSummary | null {
  if (!report?.browser) return null;
  const list = report.browser;
  const enforced = report.browserEnforced !== false;
  const failed = list.filter((c) => c.status === "fail");
  return {
    tested: list.some((c) => c.status !== "skip"),
    enforced,
    passed: list.filter((c) => c.status === "pass").length,
    failed: failed.length,
    skipped: list.filter((c) => c.status === "skip").length,
    warnings: failed.filter((c) => !enforced || !isHigh(c)).map((c) => c.id),
    checks: list.map((c) => ({ ...c, ...(c.evidence ? { evidence: c.evidence.slice(0, MAX_EVIDENCE) } : {}) })),
  };
}

/** The report comes from a sandbox that ran untrusted code: only real base64 PNGs, at most 6 and about 400 KB in total. */
export function cappedShots(shots: BrowserShot[] | undefined): BrowserShot[] {
  const out: BrowserShot[] = [];
  let used = 0;
  for (const s of Array.isArray(shots) ? shots : []) {
    if (out.length >= MAX_SHOTS) break;
    if (typeof s?.png !== "string" || !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(s.png) || used + s.png.length > MAX_SHOT_CHARS) continue;
    used += s.png.length;
    out.push({ id: String(s.id).slice(0, 80), ...(s.route ? { route: String(s.route).slice(0, 200) } : {}), png: s.png });
  }
  return out;
}

/** A saved verification record (JSON text) without its screenshots, for lists of builds. */
export function withoutShots(verification: string | null | undefined): string | null {
  if (!verification?.includes('"browserShots"')) return verification ?? null;
  try {
    const v = JSON.parse(verification);
    delete v.browserShots;
    return JSON.stringify(v);
  } catch {
    return null;
  }
}

/** Markdown section for the QA / failure report. */
export function browserMarkdown(s: BrowserSummary | null): string {
  if (!s) return "";
  if (!s.tested) return "## Real browser checks\n\nNot run: this check had no browser or no database.\n";
  const result = (c: BrowserCheck) => (c.status === "pass" ? "passed" : c.status === "fail" ? "**FAILED**" : "skipped");
  const cell = (t: string) => t.replace(/\|/g, "/").replace(/\s*\n\s*/g, " ");
  return [
    "## Real browser checks",
    "",
    `${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped.${s.enforced ? "" : " Report only (BROWSER_ENFORCE=0): failures here did not fail the check."}`,
    "",
    "| Check | Severity | Result | Evidence |",
    "| --- | --- | --- | --- |",
    ...s.checks.map((c) => `| ${cell(c.title)} | ${c.severity} | ${result(c)} | ${cell(c.evidence ?? "")} |`),
    "",
  ].join("\n");
}
