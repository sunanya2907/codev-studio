// CI helper:  node scripts/assert-journeys.mjs <report.json> [ids that must FAIL...]
// Covers the HTTP journeys, the logged-in attacks and the real-browser checks (report.browser).
// Without ids: every one of them must pass (none failed, none skipped).
// With ids: exactly those checks fail, everything else passes, so one flaw is caught by its own check and nothing else.
import fs from "node:fs";

const [file, ...mustFail] = process.argv.slice(2);
const report = JSON.parse(fs.readFileSync(file, "utf8"));
const checks = [...(report.journeys ?? []), ...(report.security?.probes ?? []).filter((p) => p.group === "journey"), ...(report.browser ?? [])];
for (const c of checks) console.log(`  ${c.status.padEnd(4)} ${c.severity.padEnd(8)} ${c.id}${c.evidence ? "  - " + c.evidence.slice(0, 160) : ""}`);
const problems = [];
if (!report.journeys?.length) problems.push("the report has no journeys (they did not run)");
if (!report.browser?.length) problems.push(`the report has no browser checks (they did not run: ${report.steps?.find((s) => s.name === "browser")?.reason ?? "no reason given"})`);
const shots = report.browserShots ?? [];
const size = shots.reduce((n, s) => n + s.png.length, 0);
const browserFailed = (report.browser ?? []).filter((c) => c.status === "fail").length;
if (shots.length > 6 || size > 400_000) problems.push(`too many screenshots: ${shots.length}, ${size} characters`);
if (!browserFailed !== !shots.length) problems.push(`${browserFailed} browser checks failed, but there are ${shots.length} screenshots`);
const failed = checks.filter((c) => c.status === "fail").map((c) => c.id).sort();
const skipped = checks.filter((c) => c.status === "skip").map((c) => c.id);
if (JSON.stringify(failed) !== JSON.stringify([...mustFail].sort())) problems.push(`failed checks are [${failed.join(", ")}], expected [${mustFail.join(", ")}]`);
if (skipped.length) problems.push(`checks were skipped (no proof): ${skipped.join(", ")}`);
if (problems.length) {
  console.error("ASSERTION FAILED:\n- " + problems.join("\n- "));
  process.exit(1);
}
const ms = report.steps?.find((s) => s.name === "browser")?.ms;
console.log(`journey assertions ok (${checks.length} checks, ${report.browser.length} of them in a real browser, which took ${Math.round(ms / 1000)} s)`);
