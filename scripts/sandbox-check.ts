// One-command check of your verification setup:   npm run sandbox:check
// Sends a small sample project through the sandbox that VERIFY_SANDBOX selects (Cloud Run Jobs or local) and prints every step.
// For Cloud Run it proves: the service account can sign in, upload to the bucket, start the job, read the report, and that the
// image contains PostgreSQL (the database steps must pass: a check without a database does not count).
import { sandboxFromEnv } from "@/lib/sandbox";
import { parseReport } from "@/lib/build/error-parser";
import { sampleProject } from "./sample-project";

async function main() {
  const { sandbox, mode, problems } = sandboxFromEnv();
  if (problems.length || !sandbox) {
    console.error(`Verification is not ready (VERIFY_SANDBOX=${mode}):\n- ${problems.join("\n- ") || "VERIFY_SANDBOX is off; set it to cloudrun or local."}`);
    process.exit(1);
  }
  const project = sampleProject("good");
  console.log(`Checking a sample project (${project.files.length} files) in the "${sandbox.name}" sandbox. This takes 1 to 5 minutes...`);
  const started = Date.now();
  const report = await sandbox.verify({ files: project.files, round: 0 });
  for (const s of report.steps) console.log(`  ${s.name.padEnd(16)} ${s.status.padEnd(8)} ${String(s.ms).padStart(7)} ms${s.reason ? `   (${s.reason})` : ""}`);
  console.log(`Finished in ${Math.round((Date.now() - started) / 1000)} s. Pages opened: ${report.pages.map((p) => `${p.route}=${p.status}`).join(", ") || "none"}`);
  const errors = parseReport(report, project.files.map((f) => f.path));
  if (!report.ok) {
    console.error("\nThe sample project FAILED:\n" + errors.map((e) => `- ${e.file ?? ""}${e.line ? ":" + e.line : ""} ${e.message}`).join("\n"));
    process.exit(1);
  }
  if (report.degraded && sandbox.requiresDatabase) {
    console.error("\nThe check passed WITHOUT a database: the sandbox image has no PostgreSQL. Rebuild the image from sandbox/Dockerfile.");
    process.exit(1);
  }
  console.log(report.degraded ? "\nOK (no database in this local sandbox: schema push and seed were skipped)." : "\nOK: everything passed, including the database steps. The verification sandbox is ready.");
}
main().catch((e) => {
  console.error("Sandbox check failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
