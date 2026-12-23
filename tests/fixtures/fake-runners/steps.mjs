// Stand-in runner that tells its steps while it runs, the way sandbox/runner.mjs does: "[runner] STEP {...}" lines on stderr.
import fs from "node:fs";
const arg = (n) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const project = JSON.parse(fs.readFileSync(arg("in"), "utf8"));
const step = (s) => process.stderr.write(`[runner] STEP ${JSON.stringify(s)}\n`);
step({ name: "install", status: "working" });
step({ name: "install", status: "ok", ms: 12 });
process.stderr.write("[runner] STEP {not json\n"); // a damaged line is ignored
process.stderr.write("npm warn some other output of a tool\n");
process.stderr.write(`[runner] STEP ${JSON.stringify({ name: "build", status: "working" })}`); // a line that arrives in two pieces
process.stderr.write("\n");
step({ name: "build", status: "failed", ms: 34 });
step({ name: "x".repeat(80), status: "ok" }); // not a step name: ignored
step({ name: "smoke", status: "exploded" }); // not a status: ignored
fs.writeFileSync(arg("out"), JSON.stringify({ version: 1, ok: false, degraded: false, durationMs: 5, node: process.version, files: project.files.length, steps: [{ name: "install", status: "ok", ms: 12, output: "" }, { name: "build", status: "failed", ms: 34, output: "boom" }], pages: [] }));
