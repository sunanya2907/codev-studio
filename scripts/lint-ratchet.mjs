// "No new lint errors" gate. The codebase had no working lint before; fixing every old finding at once would mean
// rewriting EditorClient.tsx and others (planned for Phase 5). Until then CI fails when the number of ERRORS goes
// UP compared with .lint-baseline.json, and the number can only be lowered:
//   node scripts/lint-ratchet.mjs            check (CI)
//   node scripts/lint-ratchet.mjs --update   record a lower baseline after fixing findings
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FILE = ".lint-baseline.json";
let out = "";
try {
  out = execSync("npx eslint . -f json", { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
} catch (e) {
  out = e.stdout?.toString() ?? ""; // eslint exits with 1 when it finds errors; the JSON is still on stdout
}
if (!out.trim()) {
  console.error("ESLint produced no output (is it installed? run: npm install).");
  process.exit(2);
}
const results = JSON.parse(out);
const errors = results.reduce((n, f) => n + f.errorCount, 0);
const warnings = results.reduce((n, f) => n + f.warningCount, 0);
const baseline = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")).errors : null;

if (process.argv.includes("--update") || baseline === null) {
  if (baseline !== null && errors > baseline) {
    console.error(`Refusing to raise the baseline (${baseline} -> ${errors}). Fix the new errors instead.`);
    process.exit(1);
  }
  writeFileSync(FILE, JSON.stringify({ errors, warnings, note: "Lower this by fixing lint errors; CI blocks any increase." }, null, 2) + "\n");
  console.log(`Baseline recorded: ${errors} errors, ${warnings} warnings.`);
  process.exit(0);
}
if (errors > baseline) {
  console.error(`Lint errors went UP: ${errors} (baseline ${baseline}). Run "npm run lint" and fix the new ones.`);
  process.exit(1);
}
console.log(`Lint OK: ${errors} errors (baseline ${baseline})${errors < baseline ? ' - lower it with "node scripts/lint-ratchet.mjs --update"' : ""}.`);
