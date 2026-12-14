import fs from "node:fs";
fs.writeFileSync(process.argv[process.argv.indexOf("--out") + 1], JSON.stringify({ hello: "world" }));
