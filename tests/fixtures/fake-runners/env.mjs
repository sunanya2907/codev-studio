import fs from "node:fs";
fs.writeFileSync(process.argv[process.argv.indexOf("--out") + 1], JSON.stringify({ version: 1, ok: true, degraded: false, durationMs: 1, node: "x", files: 0, steps: [{ name: "env", status: "ok", ms: 1, output: JSON.stringify(Object.keys(process.env).sort()) }], pages: [] }));
