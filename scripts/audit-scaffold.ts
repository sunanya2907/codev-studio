// Dependency audit of the packages EVERY generated website ships with (the exact versions pinned in lib/scaffold.ts).
//   npm run audit:scaffold
// New advisories appear without any code change, so CI runs this every day too. It fails when a high or critical advisory is not on
// security/audit-allowlist.json (or its review date has passed): that is the moment to decide - bump the version, or accept it
// in the allowlist with a reason and a mitigation.
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateAudit, staleAllowlistEntries } from "@/lib/build/security/audit";
import { sampleProject } from "./sample-project";
import { summarizeAudit } from "../sandbox/probes.mjs";

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-audit-"));
  try {
    const pkg = sampleProject("good").files.find((f) => f.path === "package.json");
    if (!pkg) throw new Error("The scaffold has no package.json.");
    fs.writeFileSync(path.join(dir, "package.json"), pkg.content);
    const run = (cmd: string) => {
      try {
        return execSync(cmd, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 });
      } catch (e) {
        return (e as { stdout?: string }).stdout ?? ""; // npm audit exits with 1 when it finds something; the JSON is on stdout
      }
    };
    run("npm install --package-lock-only --ignore-scripts --no-audit --no-fund");
    const out = run("npm audit --omit=dev --json");
    const start = out.indexOf("{");
    if (start < 0) throw new Error("npm audit gave no answer (registry not reachable?).");
    const audit = summarizeAudit(JSON.parse(out.slice(start)));
    const verdict = evaluateAudit(audit);

    console.log(`Dependencies of generated websites: ${JSON.stringify(audit.counts)}`);
    for (const a of verdict.accepted) console.log(`  accepted  [${a.severity}] ${a.package} ${a.id} (review by ${a.reviewBy})\n            ${a.title}`);
    for (const b of verdict.blocking) console.log(`  BLOCKING  [${b.severity}] ${b.package} ${b.id}: ${b.why}\n            ${b.title}\n            ${b.url}`);
    const stale = staleAllowlistEntries(audit);
    if (stale.length) console.log(`\nNote: these allowlist entries no longer match any advisory and can be removed: ${stale.map((e) => e.id).join(", ")}`);
    if (verdict.blocking.length) {
      console.error(`\n${verdict.blocking.length} advisory(ies) block publishing. Bump the dependency in lib/scaffold.ts (PINNED_VERSIONS), or accept it in security/audit-allowlist.json with a reason and a mitigation.`);
      process.exit(1);
    }
    console.log("\nOK: no unaccepted high or critical advisory.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main();
