import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SandboxError } from "@/lib/build/verify-types";
import { createLocalSandbox, isRunnerReport, runnerEnv } from "@/lib/sandbox/local";

const runner = (name: string) => path.resolve("tests/fixtures/fake-runners", name);
const files = [{ path: "app/page.tsx", content: "x" }, { path: "package.json", content: "{}" }];
const sb = (name: string, extra: Parameters<typeof createLocalSandbox>[0] = {}) => createLocalSandbox({ runnerPath: runner(name), minTimeoutMs: 200, env: { PATH: process.env.PATH }, ...extra });

describe("local sandbox", () => {
  it("hands the project to the runner and returns its report", async () => {
    const report = await sb("ok.mjs").verify({ files, round: 0 });
    expect(report).toMatchObject({ ok: true, files: 2, steps: [{ name: "echo", output: "app/page.tsx,package.json" }] });
  });

  it("passes the runner's step lines on while it runs (for the progress panel) and ignores anything else", async () => {
    const seen: unknown[] = [];
    const report = await sb("steps.mjs").verify({ files, round: 0, onStep: (s) => seen.push(s) });
    expect(seen).toEqual([
      { name: "install", status: "working" },
      { name: "install", status: "ok", ms: 12 },
      { name: "build", status: "working" },
      { name: "build", status: "failed", ms: 34 },
    ]);
    expect(report).toMatchObject({ ok: false, steps: [{ name: "install" }, { name: "build" }] });
  });

  it("a progress listener that fails does not change the check", async () => {
    const report = await sb("steps.mjs").verify({ files, round: 0, onStep: () => { throw new Error("the browser went away"); } });
    expect(report.ok).toBe(false);
    await expect(sb("crash.mjs").verify({ files, round: 0, onStep: () => {} })).rejects.toThrow(/no report \(exit 1\)[\s\S]*boom/);
  });

  it("kills a runner that does not finish, and says so", async () => {
    const t0 = Date.now();
    await expect(sb("hang.mjs", { timeoutMs: 500 }).verify({ files, round: 0 })).rejects.toThrow(/did not finish within/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("respects the deadline of the build, not only its own limit", async () => {
    const t0 = Date.now();
    await expect(sb("hang.mjs", { timeoutMs: 60_000 }).verify({ files, round: 0, deadline: Date.now() + 400 })).rejects.toBeInstanceOf(SandboxError);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("a runner that crashes without a report is a sandbox failure with its stderr", async () => {
    await expect(sb("crash.mjs").verify({ files, round: 0 })).rejects.toThrow(/no report \(exit 1\)[\s\S]*boom/);
  });

  it("an unreadable or wrongly shaped report is a sandbox failure, never a pass", async () => {
    await expect(sb("garbage.mjs").verify({ files, round: 0 })).rejects.toThrow(/could not be read/);
    await expect(sb("wrongshape.mjs").verify({ files, round: 0 })).rejects.toThrow(/unexpected shape/);
  });

  it("a missing runner file is a permanent (not retried) failure", async () => {
    const e = await createLocalSandbox({ runnerPath: "/nope/runner.mjs" }).verify({ files, round: 0 }).catch((x) => x);
    expect(e).toBeInstanceOf(SandboxError);
    expect(e.transient).toBe(false);
  });

  it("cleans up its temporary folder", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-test-"));
    await sb("ok.mjs", { tmpDir: tmp }).verify({ files, round: 0 });
    await sb("crash.mjs", { tmpDir: tmp }).verify({ files, round: 0 }).catch(() => {});
    expect(fs.readdirSync(tmp)).toEqual([]);
    fs.rmSync(tmp, { recursive: true });
  });

  it("the runner never receives the worker's secrets", async () => {
    const worker = { PATH: process.env.PATH, DATABASE_URL: "postgresql://secret", GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a", GCP_SERVICE_ACCOUNT_JSON: "{}", RUNNER_NPM_REGISTRY: "https://reg", PRISMA_ENGINES_MIRROR: "m", NODE_EXTRA_CA_CERTS: "/ca.pem", SOMETHING_ELSE: "x", RUNNER_PASS_ENV: "NODE_EXTRA_CA_CERTS" };
    const report = await sb("env.mjs", { env: worker }).verify({ files, round: 0 });
    const keys: string[] = JSON.parse(report.steps[0].output);
    for (const secret of ["DATABASE_URL", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "GCP_SERVICE_ACCOUNT_JSON", "SOMETHING_ELSE"]) expect(keys).not.toContain(secret);
    for (const needed of ["PATH", "RUNNER_NPM_REGISTRY", "PRISMA_ENGINES_MIRROR", "NODE_EXTRA_CA_CERTS", "RUNNER_TIMEOUT_MS", "RUNNER_TMP"]) expect(keys).toContain(needed);
  });
});

describe("helpers", () => {
  it("runnerEnv keeps only the safe subset", () => {
    expect(Object.keys(runnerEnv({ PATH: "p", HOME: "h", DATABASE_URL: "d", RUNNER_X: "1", PRISMA_Y: "2", FOO: "3" })).sort()).toEqual(["HOME", "PATH", "PRISMA_Y", "RUNNER_X"]);
  });
  it("isRunnerReport accepts real reports and rejects junk", () => {
    expect(isRunnerReport(JSON.parse(fs.readFileSync("tests/fixtures/runner-reports/nodb.json", "utf8")))).toBe(true);
    for (const bad of [null, {}, { ok: true }, { ok: true, steps: [{}] }, "x", { ok: "yes", steps: [] }]) expect(isRunnerReport(bad)).toBe(false);
  });
});
