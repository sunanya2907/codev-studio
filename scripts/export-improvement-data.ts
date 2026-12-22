// The ONLY way to take prompts out of the studio for improving Build_Core (lib/consent.ts improvementRecords):
//   - only from people who switched "use my prompts to improve Build_Core" ON (User.improveConsent)
//   - only their prompt, never the code or text the AI providers wrote (their terms forbid training on it)
//   - personal details and secrets removed, no prompts about children or health, no account ids (a one-way reference)
// Writes JSON Lines to the file given (default improvement-data.jsonl). Run where DATABASE_URL points at the studio database:
//   node --env-file=.env --import tsx scripts/export-improvement-data.ts improvement-data.jsonl
// Run it again before every use: people who switched consent off since the last export are left out.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { db } from "../lib/db";
import { improvementRecords } from "../lib/consent";

async function main() {
  const out = process.argv[2] || "improvement-data.jsonl";
  const salt = randomBytes(16).toString("hex"); // new every export: references cannot be joined across exports
  const ref = (id: string) => createHash("sha256").update(salt + id).digest("hex").slice(0, 16);
  const rows = await db.generationHistory.findMany({
    where: { user: { improveConsent: true } },
    select: { id: true, prompt: true, createdAt: true, user: { select: { improveConsent: true } } },
    orderBy: { createdAt: "asc" },
  });
  const records = improvementRecords(rows, ref);
  fs.writeFileSync(out, records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""));
  console.log(`${records.length} prompts from consenting users written to ${out} (${rows.length - records.length} left out: empty or sensitive).`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
