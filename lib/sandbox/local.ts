// Local sandbox: runs sandbox/runner.mjs as a child process on THIS machine. For development, CI and self-hosting.
// It is NOT isolated like a container: the generated code runs with the permissions of the worker's user. Production uses the
// Cloud Run sandbox (lib/sandbox/cloudrun.ts), where every check runs in its own throw-away container.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SandboxError, toStepUpdate, type RunnerReport, type Sandbox, type VerifyInput } from "@/lib/build/verify-types";

export type LocalSandboxOptions = {
  runnerPath?: string;
  /** Hard limit for one check. */
  timeoutMs?: number;
  /** Environment of the process the runner is started from (default process.env). Only the safe subset below is passed on. */
  env?: Record<string, string | undefined>;
  tmpDir?: string;
  /** Shortest time a check is given (tests use a tiny value). */
  minTimeoutMs?: number;
};

const PASS_THROUGH = ["PATH", "HOME", "USERPROFILE", "SystemRoot", "ComSpec", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "LANG"];

/** The runner gets only what it needs: never the worker's database URL or AI keys. */
export function runnerEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const extra = (env.RUNNER_PASS_ENV ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const k of Object.keys(env)) if (PASS_THROUGH.includes(k) || k.startsWith("RUNNER_") || k.startsWith("PRISMA_") || extra.includes(k)) out[k] = env[k];
  return out;
}

export function isRunnerReport(x: unknown): x is RunnerReport {
  const r = x as Partial<RunnerReport> | null;
  return !!r && typeof r === "object" && typeof r.ok === "boolean" && Array.isArray(r.steps) && r.steps.every((s) => s && typeof s.name === "string" && typeof s.status === "string");
}

export function createLocalSandbox(opts: LocalSandboxOptions = {}): Sandbox {
  const env = opts.env ?? process.env;
  const runner = path.resolve(opts.runnerPath ?? env.VERIFY_RUNNER_PATH ?? "sandbox/runner.mjs");
  const limit = opts.timeoutMs ?? (Number(env.VERIFY_TIMEOUT_MS) || 15 * 60_000);

  return {
    name: "local",
    requiresDatabase: false,
    async verify(input: VerifyInput): Promise<RunnerReport> {
      if (!fs.existsSync(runner)) throw new SandboxError(`The sandbox runner was not found at ${runner}.`, false);
      const dir = fs.mkdtempSync(path.join(opts.tmpDir ?? os.tmpdir(), "bc-job-"));
      const inFile = path.join(dir, "project.json");
      const outFile = path.join(dir, "report.json");
      try {
        fs.writeFileSync(inFile, JSON.stringify({ files: input.files.map((f) => ({ path: f.path, content: f.content })), ...(input.browserEnforce === false ? { checks: { browserEnforce: false } } : {}) }));
        const remaining = input.deadline ? input.deadline - Date.now() : Infinity;
        const timeoutMs = Math.max(opts.minTimeoutMs ?? 10_000, Math.min(limit, remaining));
        const childEnv = { ...runnerEnv(env), RUNNER_TIMEOUT_MS: String(Math.max(30_000, timeoutMs - 15_000)), RUNNER_TMP: dir } as unknown as NodeJS.ProcessEnv;
        const isWin = process.platform === "win32";

        const result = await new Promise<{ code: number | null; timedOut: boolean; stderr: string }>((resolve) => {
          const child = spawn(process.execPath, [runner, "--in", inFile, "--out", outFile], { env: childEnv, stdio: ["ignore", "pipe", "pipe"], detached: !isWin });
          child.stdout.resume(); // the runner reports through the file; its progress goes to stderr
          let stderr = "";
          let partial = ""; // the start of a line that has not ended yet
          let timedOut = false;
          // "[runner] STEP {...}" lines go to the progress panel while the check runs; everything else is kept for error messages
          const take = (line: string) => {
            const step = /^\[runner\] STEP (\{.*\})\s*$/.exec(line);
            if (!step) return void (stderr = (stderr + line + "\n").slice(-4000));
            try {
              const update = toStepUpdate(JSON.parse(step[1]));
              if (update) input.onStep?.(update);
            } catch {
              /* a damaged line, or a listener that failed: the check goes on */
            }
          };
          child.stderr.setEncoding("utf8"); // whole characters, even when a chunk ends in the middle of one
          child.stderr.on("data", (d: string) => {
            const lines = (partial + d).split("\n");
            partial = (lines.pop() ?? "").slice(-20_000);
            for (const l of lines) take(l.replace(/\r$/, ""));
          });
          const kill = () => {
            try {
              if (isWin) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
              else process.kill(-(child.pid as number), "SIGKILL");
            } catch {
              /* already gone */
            }
          };
          const timer = setTimeout(() => ((timedOut = true), kill()), timeoutMs);
          const onAbort = () => kill();
          input.signal?.addEventListener("abort", onAbort, { once: true });
          child.on("error", (e) => (clearTimeout(timer), resolve({ code: 127, timedOut, stderr: stderr + partial + e.message })));
          child.on("close", (code) => (clearTimeout(timer), input.signal?.removeEventListener("abort", onAbort), resolve({ code, timedOut, stderr: stderr + partial })));
        });

        if (result.timedOut) throw new SandboxError(`The check did not finish within ${Math.round(timeoutMs / 1000)} seconds.`, true);
        if (!fs.existsSync(outFile)) throw new SandboxError(`The runner produced no report (exit ${result.code}). ${result.stderr.slice(-300)}`, true);
        let parsed: unknown;
        try {
          parsed = JSON.parse(fs.readFileSync(outFile, "utf8"));
        } catch {
          throw new SandboxError("The runner's report could not be read.", true);
        }
        if (!isRunnerReport(parsed)) throw new SandboxError("The runner's report has an unexpected shape.", true);
        return parsed;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
