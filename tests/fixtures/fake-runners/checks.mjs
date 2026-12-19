// Stand-in runner: reports which switches ("checks") arrived with the project.
import fs from "node:fs";
const arg = (n) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const project = JSON.parse(fs.readFileSync(arg("in"), "utf8"));
fs.writeFileSync(arg("out"), JSON.stringify({ version: 1, ok: true, degraded: false, durationMs: 5, node: process.version, files: 1, steps: [{ name: "checks", status: "ok", ms: 1, output: String(JSON.stringify(project.checks)) }], pages: [] }));
