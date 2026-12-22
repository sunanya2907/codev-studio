// CI's daily scheduled run (GitHub often starts it hours late) used to share its concurrency group with pushes to main, so with
// cancel-in-progress it cancelled the checks of a push that was still running. Pushes and the schedule must be in different
// groups, while a newer push still stops the older push's run.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const active = workflow
  .split(/\r?\n/)
  .filter((line) => !/^\s*#/.test(line)) // comments do not count
  .join("\n");

/** The workflow-level concurrency block: its group template and its cancel-in-progress value. */
function concurrency(): { group: string; cancel: string } {
  const body = /^concurrency:\n((?:[ \t]+.*(?:\n|$))+)/m.exec(active)?.[1] ?? "";
  return {
    group: /^[ \t]+group:[ \t]*(.+?)[ \t]*$/m.exec(body)?.[1] ?? "",
    cancel: /^[ \t]+cancel-in-progress:[ \t]*(.+?)[ \t]*$/m.exec(body)?.[1] ?? "",
  };
}

type Run = { event_name: string; ref: string; sha: string; run_id: string; workflow: string };

/** The group GitHub gives a run, for plain `${{ github.<name> }}` parts. Anything else fails, so this test gets updated. */
function groupFor(template: string, run: Run): string {
  return template.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (whole: string, expr: string) => {
    const name = /^github\.([a-z_]+)$/.exec(expr)?.[1];
    if (!name || !(name in run)) throw new Error(`this test cannot work out ${whole}: teach groupFor about it`);
    return run[name as keyof Run];
  });
}

const push1: Run = { event_name: "push", ref: "refs/heads/main", sha: "a1", run_id: "101", workflow: "ci" };
const push2: Run = { ...push1, sha: "b2", run_id: "102" };
const daily: Run = { ...push1, event_name: "schedule", run_id: "103" }; // same commit, started later
const pr7: Run = { event_name: "pull_request", ref: "refs/pull/7/merge", sha: "c3", run_id: "104", workflow: "ci" };
const pr8: Run = { ...pr7, ref: "refs/pull/8/merge", sha: "d4", run_id: "105" };

describe("CI concurrency (.github/workflows/ci.yml)", () => {
  it("runs on pushes to main and on a daily schedule, with a concurrency group", () => {
    expect(active).toMatch(/^\s*push:\s*$/m);
    expect(active).toMatch(/^\s*schedule:\s*$/m);
    expect(active).toMatch(/^\s*-\s*cron:\s*"[^"]+"/m);
    expect(concurrency().group).not.toBe("");
  });

  it("the daily scheduled run can never cancel a push's checks, and a push never cancels it", () => {
    const { group } = concurrency();
    expect(groupFor(group, daily)).not.toBe(groupFor(group, push1));
  });

  it("a newer push still stops the older push's run; pull requests stay apart from main and from each other", () => {
    const { group, cancel } = concurrency();
    expect(cancel).toBe("true");
    expect(groupFor(group, push2)).toBe(groupFor(group, push1));
    expect(groupFor(group, pr7)).not.toBe(groupFor(group, push1));
    expect(groupFor(group, pr8)).not.toBe(groupFor(group, pr7));
  });
});
