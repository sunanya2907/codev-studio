// Agent 5 (the QA & security review) runs as its OWN request after agents 1-4 are saved, so it gets
// a fresh time budget. While it is running, the saved QA text carries this marker.
export const QA_PENDING_MARKER = "<!--QA_PENDING-->";
const WARN_MARKER = "<!--WARNINGS-->";

export const isQaPending = (text?: string | null): boolean => !!text && text.includes(QA_PENDING_MARKER);

/** The placeholder saved with the build; `warnings` (small problems found in agents 1-4) are carried along. */
export function qaPendingText(warnings: string[] = []): string {
  return (
    "# QA & Security Report\nAgent 5 is reviewing your finished code. The report appears here in a moment.\n" +
    QA_PENDING_MARKER +
    (warnings.length ? `\n${WARN_MARKER}\n${warnings.map((w) => `- ${w}`).join("\n")}` : "")
  );
}

/** Warnings carried inside the placeholder, as a Markdown block ("" when there are none). */
export function carriedWarnings(text: string): string {
  const i = text.indexOf(WARN_MARKER);
  if (i < 0) return "";
  const lines = text.slice(i + WARN_MARKER.length).trim();
  return lines ? `\n\n---\n## Output warnings\nThe agents' answers passed with these small problems:\n${lines}\n` : "";
}

// ------------------------------------------------------------------------------------------------ honest reports (no made-up claims)
// The AI reviewer only READS the code. It must never look as if it had tested something: ticked checkboxes ("- [x] Production
// build checks passed") and check-mark emojis are turned into plain bullets, and the report starts with what the automatic
// check of THIS build really did (from its stored verification record), or with "Not verified" when nothing was checked.

/** Plain bullets instead of ticked checkboxes and check-mark emojis (the reviewer read the code; it did not run anything). */
export function stripClaims(markdown: string): string {
  return markdown
    .replace(/^(\s*[-*+]\s+)\[[xX]\]\s*/gm, "$1")
    .replace(/[\u2705\u2714\u2611]\uFE0F?\s?/g, "");
}

/** What the stored verification record says (lib/build/job-runner.ts VerificationRecord), loosely typed so this module stays pure. */
export type CheckedRecord = {
  status: string;
  repairs?: number;
  degraded?: boolean;
  checkedAt?: string;
  journeys?: { tested: boolean; passed: number; failed: number; skipped: number } | null;
  browser?: { tested: boolean; passed: number; failed: number; skipped: number } | null;
  security?: { probes: { passed: number; failed: number }; blocked: boolean } | null;
} | null;

/** The first section of every QA report: what was really checked, written by code from the build's own record. */
export function checkedSection(v: CheckedRecord): string {
  const head = "## What the automatic check really did\n";
  if (!v) return `${head}**Not verified.** No automatic check result is stored for this build: it was not compiled, started or tested by Build_Core. The review below comes from reading the code only.\n`;
  if (v.status === "skipped") return `${head}**Not verified.** Verification was switched off when this build was made: it was not compiled, started or tested. The review below comes from reading the code only.\n`;
  if (v.status !== "passed") return `${head}**Not verified.** This build did not pass its automatic check; it is a draft, not a delivered website.\n`;
  const lines = [`- Compiled, built and started: **passed**${v.checkedAt ? ` on ${v.checkedAt.slice(0, 10)}` : ""}${v.repairs ? ` (after ${v.repairs} repair round${v.repairs === 1 ? "" : "s"})` : ""}${v.degraded ? ", without a database (less proof than a full run)" : ""}.`];
  if (v.journeys?.tested) lines.push(`- User journeys on the running site: ${v.journeys.passed} passed, ${v.journeys.failed} failed, ${v.journeys.skipped} skipped.`);
  else lines.push("- User journeys: not run for this build.");
  if (v.browser?.tested) lines.push(`- Browser checks: ${v.browser.passed} passed, ${v.browser.failed} failed, ${v.browser.skipped} skipped.`);
  else lines.push("- Browser checks: not run for this build.");
  if (v.security) lines.push(`- Security probes: ${v.security.probes.passed} passed, ${v.security.probes.failed} failed${v.security.blocked ? " (**blocked**: do not publish until fixed)" : ""}.`);
  return `${head}${lines.join("\n")}\n\nOnly the lines above were tested by running the site. The review below comes from reading the code.\n`;
}

/** The text shown when a build has no QA report yet (never a claim that something passed). */
export const QA_NOT_READY = "# QA & Security Report\n\nQA report pending: Agent 5's review appears here when the build and its checks are finished.";
/** The text shown before the first build (the editor's starting state). */
export const QA_BEFORE_FIRST_BUILD = "# QA & Security Report\n\nAgent 5's report appears here after your first build. It starts with what the automatic check really tested (compile, build, every page, user journeys, security probes), followed by a review of the code.";
