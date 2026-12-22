// The Privacy Notice promises that old activity and sign-in records are deleted (lib/retention.ts). Only /api/debug/run does
// that, so the debug-agent workflow must call it on a schedule, without putting its reply into the public Actions log.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/debug-agent.yml", "utf8");
const active = workflow
  .split(/\r?\n/)
  .filter((line) => !/^\s*#/.test(line)) // comments do not count
  .join("\n");

describe("daily clean-up (.github/workflows/debug-agent.yml)", () => {
  it("runs once a day and can still be started by hand", () => {
    expect(active).toMatch(/^\s*schedule:\s*$/m);
    const crons = [...active.matchAll(/^\s*-\s*cron:\s*"([^"]+)"/gm)].map((m) => m[1]);
    expect(crons).toHaveLength(1);
    const [minute, hour, ...rest] = crons[0].split(/\s+/);
    expect(minute).toMatch(/^\d{1,2}$/);
    expect(hour).toMatch(/^\d{1,2}$/);
    expect(rest).toEqual(["*", "*", "*"]);
    expect(active).toMatch(/^\s*workflow_dispatch:/m);
  });

  it("calls /api/debug/run with the cron secret, keeps secrets out of the command line and prints only counts", () => {
    expect(active).toMatch(/curl -fsS[^\n]*Authorization: Bearer \$CRON_SECRET[^\n]*\/api\/debug\/run[^\n]*-o reply\.json/);
    const secretLines = active.split("\n").filter((line) => line.includes("secrets."));
    expect(secretLines).toHaveLength(2);
    for (const line of secretLines) expect(line).toMatch(/^\s+[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}\s*$/);
    expect(active).toMatch(/jq -c '\{/);
    expect(active).toMatch(/^permissions: \{\}\s*$/m);
  });

  it("the route it calls deletes the old records", () => {
    expect(readFileSync("app/api/debug/run/route.ts", "utf8")).toMatch(/prunePersonalData\(\)/);
  });
});
