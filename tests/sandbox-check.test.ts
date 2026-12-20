// What `npm run sandbox:check` says at the end. The owner decides by these lines whether the setup is ready, so "everything passed" must be true.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const run = (report: object, env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/sandbox-check.ts"], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, RUNNER_BROWSER_CHANNEL: undefined, ...env, VERIFY_SANDBOX: "local", VERIFY_RUNNER_PATH: "tests/fixtures/fake-runners/report.mjs", RUNNER_FAKE_REPORT: JSON.stringify(report) },
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
};
const check = (id: string, status: "pass" | "fail" | "skip", evidence?: string) => ({ id, title: `Check ${id}`, severity: "medium", status, evidence, group: "browser" });
const LATE = "the time for browser checks was used up";

describe("sandbox:check tells the whole truth about the browser", { timeout: 90_000 }, () => {
  it("every check judged: everything passed", () => {
    const { code, text } = run({ browserCapable: true, browser: [check("a", "pass"), check("b", "pass")] });
    expect(text).toContain("Browser checks: 2 passed, 0 failed, 0 skipped.");
    expect(text).toContain("OK: everything passed");
    expect(code).toBe(0);
  });
  it("some skipped: says which, why, and never 'everything passed'", () => {
    const report = { browserCapable: true, browser: [check("a", "pass"), check("b", "skip", LATE)] };
    const { code, text } = run(report);
    expect(text).toContain("Browser checks: 1 passed, 0 failed, 1 skipped.");
    expect(text).toContain(`skipped: Check b (${LATE})`);
    expect(text).toContain("OK, but NOT complete: 1 of 2 browser checks were skipped");
    expect(text).toContain("see RUNNER_BROWSER_CHANNEL in README.md");
    expect(text).not.toContain("everything passed");
    expect(code).toBe(0);
    expect(run(report, { RUNNER_BROWSER_CHANNEL: "msedge" }).text).not.toContain("see RUNNER_BROWSER_CHANNEL"); // already done
  });
  it("a browser that judged nothing fails the check and gives the reason", () => {
    const { code, text } = run({ browserCapable: true, browser: [check("browser", "skip", "RUNNER_BROWSER_CHANNEL=msedge: this browser is not installed here")] });
    expect(text).toContain("the real browser judged nothing: RUNNER_BROWSER_CHANNEL=msedge: this browser is not installed here");
    expect(code).toBe(1);
  });
  it("no browser on this machine: names the setting, not the image", () => {
    const { code, text } = run({ browserCapable: false, browser: [] });
    expect(text).toContain("Set RUNNER_PLAYWRIGHT to turn them on");
    expect(text).not.toContain("Dockerfile");
    expect(code).toBe(0);
  });
});
