// CI helper:  node scripts/assert-report.mjs <report.json> <ok|fail> [stepsThatMustBeOk...] [--failed=step]
// Fails (exit 1) when the runner's report does not say what the job expects.
import fs from "node:fs";

const [file, expectation, ...rest] = process.argv.slice(2);
const report = JSON.parse(fs.readFileSync(file, "utf8"));
const mustBeOk = rest.filter((a) => !a.startsWith("--"));
const mustFail = rest.find((a) => a.startsWith("--failed="))?.slice(9);
const table = report.steps.map((s) => `  ${s.name.padEnd(16)} ${s.status.padEnd(8)} ${s.ms} ms${s.reason ? "  (" + s.reason + ")" : ""}`).join("\n");
console.log(`${file}: ok=${report.ok} degraded=${report.degraded}\n${table}`);

const problems = [];
if (expectation === "ok" && !report.ok) problems.push("expected the project to pass, but it failed");
if (expectation === "fail" && report.ok) problems.push("expected the project to fail, but it passed");
if (expectation === "ok" && report.degraded) problems.push("the check ran without a database (degraded): the image must contain PostgreSQL");
for (const name of mustBeOk) if (report.steps.find((s) => s.name === name)?.status !== "ok") problems.push(`step ${name} was not ok`);
if (mustFail && report.steps.find((s) => s.name === mustFail)?.status !== "failed") problems.push(`step ${mustFail} was expected to fail`);
if (problems.length) {
  console.error("ASSERTION FAILED:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log("assertions ok");
