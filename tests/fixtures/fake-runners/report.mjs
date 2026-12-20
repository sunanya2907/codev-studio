// Stand-in runner: a check that passed, changed by RUNNER_FAKE_REPORT (JSON). Used by tests/sandbox-check.test.ts.
import fs from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
const passed = { version: 1, ok: true, degraded: false, durationMs: 5, node: process.version, files: 1, steps: [{ name: "db-push", status: "ok", ms: 1, output: "" }], pages: [] };
fs.writeFileSync(out, JSON.stringify({ ...passed, ...JSON.parse(process.env.RUNNER_FAKE_REPORT ?? "{}") }));
