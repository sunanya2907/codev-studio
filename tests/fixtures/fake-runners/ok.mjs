// Stand-in runner: reads the project, writes a passing report that proves what it received.
import fs from "node:fs";
const arg = (n) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const project = JSON.parse(fs.readFileSync(arg("in"), "utf8"));
fs.writeFileSync(arg("out"), JSON.stringify({ version: 1, ok: true, degraded: false, durationMs: 5, node: process.version, files: project.files.length, steps: [{ name: "echo", status: "ok", ms: 1, output: project.files.map((f) => f.path).join(",") }], pages: [] }));
