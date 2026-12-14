// Shared types of build verification: what the sandbox runner reports and what the studio makes of it.
// No imports from the app, so it can be used anywhere (worker, tests, browser).
import type { GenFile } from "@/lib/files";

export type StepStatus = "ok" | "failed" | "skipped";

export type StepResult = {
  name: string;
  status: StepStatus;
  ms: number;
  /** Raw output (the end of it), exactly as the tool printed it. */
  output: string;
  reason?: string;
  timedOut?: boolean;
};

/** What sandbox/runner.mjs writes. */
export type RunnerReport = {
  version: number;
  ok: boolean;
  /** Some steps were skipped because this sandbox has no PostgreSQL (development machines): less proof than a full run. */
  degraded: boolean;
  durationMs: number;
  node: string;
  files: number;
  steps: StepResult[];
  pages: { route: string; kind: "page" | "api"; status: number; ok: boolean }[];
  /** The runner itself crashed (not the project). */
  runnerError?: boolean;
};

/** One thing that is wrong, in a form the Fixer agent (and a human) can act on. */
export type BuildError = {
  step: string;
  file?: string;
  line?: number;
  column?: number;
  code?: string;
  message: string;
  /**
   * false = not the code's fault (npm registry down, sandbox crashed, timeout, database unreachable): asking the AI to
   * change code cannot help, so the loop stops instead of burning money.
   */
  fixable: boolean;
};

export type VerifyReport = RunnerReport & { errors: BuildError[] };

export type VerifyInput = {
  files: GenFile[];
  /** 0 for the first check, 1.. after repairs. */
  round: number;
  /** Absolute time (ms since epoch) by which the check must be over. */
  deadline?: number;
  signal?: AbortSignal;
};

export interface Sandbox {
  readonly name: string;
  /** true = a report without a database (degraded) does not count as proof. */
  readonly requiresDatabase: boolean;
  /** Runs the project and returns the runner's report. Throws SandboxError when the sandbox itself failed. */
  verify(input: VerifyInput): Promise<RunnerReport>;
}

export class SandboxError extends Error {
  constructor(message: string, public transient = true) {
    super(message);
    this.name = "SandboxError";
  }
}
