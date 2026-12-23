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

export type ProbeSeverity = "critical" | "high" | "medium" | "low";

/** One live attack (sandbox/probes.mjs) and its verdict. "skip" = it could not judge (never a false pass). */
export type SecurityProbe = {
  id: string;
  title: string;
  severity: ProbeSeverity;
  status: "pass" | "fail" | "skip";
  route?: string;
  evidence?: string;
  /** "journey" = a logged-in attack made by the journey tester (IDOR, price tampering ...); absent for anonymous probes */
  group?: string;
};

/** One user journey or logged-in check (sandbox/journeys.mjs): same shape as a probe. "skip" = could not judge. */
export type JourneyCheck = SecurityProbe;

/** One check made with a real browser (sandbox/browser.mjs): same shape, group "browser". */
export type BrowserCheck = SecurityProbe;
/** Screenshot (PNG, base64) of a failed browser check. */
export type BrowserShot = { id: string; route?: string; png: string };
/** Screenshot (JPEG, base64) of a page of a site that passed every check: proof for its documents (lib/proof.ts). */
export type ProofShot = { route: string; title: string; jpg: string };

export type AuditFinding = { package: string; id: string; severity: string; title: string; range: string; url: string; directDependency: boolean };

export type SecurityReport = {
  probes: SecurityProbe[];
  /** `npm audit` of the project's dependencies; null when it could not run. */
  audit: { counts: { critical: number; high: number; moderate: number; low: number }; findings: AuditFinding[] } | null;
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
  /** Live security probes and the dependency audit (absent in reports of older runners). */
  security?: SecurityReport;
  /** Real user journeys against the running site and its database (absent in reports of older runners, and without a database). */
  journeys?: JourneyCheck[];
  /** What a real browser could do on the running site (absent in reports of older runners). */
  browser?: BrowserCheck[];
  browserShots?: BrowserShot[];
  /** Only when the whole check passed: screenshots of the main pages (sandbox/browser.mjs pickProofRoutes). */
  proofShots?: ProofShot[];
  /** true = this sandbox has Chromium, so missing browser results are not proof. false / absent = it has none. */
  browserCapable?: boolean;
  /** false = report only (BROWSER_ENFORCE=0): browser failures are recorded but never fail the check or block the build. */
  browserEnforced?: boolean;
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

/** One step of a check that is running, as the sandbox tells it (for the progress panel): it started, or how it ended. */
export type StepUpdate = { name: string; status: "working" | StepStatus; ms?: number };

/** A step update read from the runner's output or progress file; null when it is not one. Never throws. */
export function toStepUpdate(v: unknown): StepUpdate | null {
  const s = v as { name?: unknown; status?: unknown; ms?: unknown } | null;
  if (!s || typeof s !== "object" || typeof s.name !== "string" || !/^[a-z0-9:_-]{1,40}$/i.test(s.name)) return null;
  if (s.status !== "working" && s.status !== "ok" && s.status !== "failed" && s.status !== "skipped") return null;
  return { name: s.name, status: s.status, ...(typeof s.ms === "number" && Number.isFinite(s.ms) && s.ms >= 0 ? { ms: Math.round(s.ms) } : {}) };
}

export type VerifyInput = {
  files: GenFile[];
  /** 0 for the first check, 1.. after repairs. */
  round: number;
  /** Absolute time (ms since epoch) by which the check must be over. */
  deadline?: number;
  /** false = browser failures are only reported (BROWSER_ENFORCE=0). Default true. */
  browserEnforce?: boolean;
  signal?: AbortSignal;
  /** Told about every step while the check runs, when the sandbox can (the report still has them all). Must not throw. */
  onStep?: (step: StepUpdate) => void;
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

// ---- a question to the person during a build (lib/build/job-runner.ts shows it in the progress panel and waits) ----
export type AskOption = { id: string; label: string };
export type AskQuestion = { question: string; options: AskOption[]; /** chosen when nobody answers in time (the safe choice) */ defaultId: string };
/** by: "you" = the person chose; "timeout" = nobody answered in time, the default was taken. waitedMs: the build's clock is moved on by it. */
export type AskAnswer = { choice: string; by: "you" | "timeout"; waitedMs: number };
export type AskUser = (q: AskQuestion) => Promise<AskAnswer>;
