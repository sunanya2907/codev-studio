// Verify and repair: run the project in the sandbox; when it fails, give the real errors to the Fixer; check again.
// A build is only allowed to be delivered when the LAST check passed. Everything else ends as an explicit failure.
import { AiNotConfiguredError, AiUnavailableError } from "@/lib/ai/types";
import type { CallAI } from "@/lib/build/ai-call";
import { describeErrors, errorLines, MAX_ERRORS, parseReportAll } from "@/lib/build/error-parser";
import { requestFix } from "@/lib/build/fixer";
import type { Parts } from "@/lib/build/fixes";
import { journeyMarkdown, journeySummary, type JourneySummary } from "@/lib/build/journeys";
import { browserMarkdown, browserSummary, cappedShots, type BrowserSummary } from "@/lib/build/browser";
import { securitySummary, type SecuritySummary } from "@/lib/build/security/gate";
import { blockingSecrets, scanSecrets, secretsToErrors, type SecretFinding } from "@/lib/build/security/secrets";
import { SandboxError, type AskUser, type BrowserShot, type BuildError, type RunnerReport, type Sandbox, type StepUpdate, type VerifyReport } from "@/lib/build/verify-types";
import { assembleProject } from "@/lib/project";
import { a11yErrors, a11yFindings, auditMarkdown, siteAudit, type SiteAudit } from "@/lib/build/audit";
import { appErrors, appFindings } from "@/lib/build/app-checks";
import { isAppProject } from "@/lib/app-mode";
import type { GenFile } from "@/lib/files";

export type RoundRecord = {
  round: number;
  ok: boolean;
  errors: number;
  ms: number;
  steps: { name: string; status: string }[];
  /** Files the Fixer changed after this check. */
  fixed: string[];
};

export type VerifyOutcome = {
  /** passed: delivered. unfixed: the Fixer ran out of rounds. infrastructure: the sandbox or AI failed (not the code's fault). timeout: out of time. */
  status: "passed" | "unfixed" | "infrastructure" | "timeout";
  ok: boolean;
  /** The parts AFTER all repairs (equal to the input when nothing had to be fixed). */
  parts: Parts;
  rounds: RoundRecord[];
  errors: BuildError[];
  report: VerifyReport | null;
  /** The passing check ran without a database (development machine): weaker proof. */
  degraded: boolean;
  /** Everything the security gate knows about the delivered build (probes, dependency audit, secrets). `blocked` = do not publish. */
  security: SecuritySummary | null;
  /** What real users could do on the running site (register, login, reset, checkout ...) and the logged-in attacks. */
  journeys: JourneySummary | null;
  /** What a real browser could do on the running site (cart, checkout, dialogs, leaving the login page ...). */
  browser: BrowserSummary | null;
  /** Screenshots of failed browser checks. Only for builds that FAILED: a delivered build never carries any. */
  browserShots: BrowserShot[];
  /** Accessibility, SEO and page-weight findings of the LAST checked project (null when nothing was checked). */
  audit?: SiteAudit | null;
  message: string;
};

export type VerifyLoopDeps = {
  sandbox: Sandbox;
  callAI: CallAI;
  emit: (event: Record<string, unknown>) => void;
  /** Absolute time (ms) by which everything must be over. */
  deadline: number;
  /** Repair rounds after the first check (so at most maxRepairs + 1 sandbox runs). */
  maxRepairs?: number;
  /** false = browser failures are only reported (BROWSER_ENFORCE=0). */
  browserEnforce?: boolean;
  /**
   * Asks the person at a key moment (the repairs are stuck) and waits; the wait does not count against `deadline`. Without it
   * (tests, version checks) the loop decides by itself as before.
   */
  ask?: AskUser;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: Pick<Console, "log" | "error">;
};

export const DEFAULT_MAX_REPAIRS = 5;
/**
 * Repair rounds in a row without progress before the loop stops (a failed build is still paid AI usage). Progress = the check got
 * further (more steps passed) or found fewer errors. After the FIRST round without progress the Fixer tries another way (it
 * rewrites the failing files cleanly instead of patching them); if that does not help either, the build stops early, is saved as
 * a draft and refunded instead of spending more rounds until the time limit.
 */
export const NO_PROGRESS_LIMIT = 2;
/** At most this many repair rounds are spent on accessibility alone; what is left after them is reported, it does not fail the build. */
export const A11Y_REPAIR_ROUNDS = 2;
/** The same for the phone checks of an App build (lib/build/app-checks.ts). */
export const APP_REPAIR_ROUNDS = 2;
const MIN_TIME_FOR_CHECK_MS = 120_000;
const MIN_TIME_FOR_FIX_MS = 90_000;

export async function verifyAndRepair(input: { spec: string; parts: Parts; appName?: string }, deps: VerifyLoopDeps): Promise<VerifyOutcome> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? console;
  const maxRepairs = deps.maxRepairs ?? DEFAULT_MAX_REPAIRS;
  const rounds: RoundRecord[] = [];
  let parts = input.parts;
  let rejected: { path: string; reason: string }[] = [];
  let noChangeStreak = 0;
  let noProgress = 0; // sandbox rounds in a row that did not get further
  let prevCheck: { passed: number; errors: number } | null = null; // the last SANDBOX round (not the key scan or accessibility pre-checks)
  let last: VerifyReport | null = null;
  let lastSecrets: SecretFinding[] = [];
  let lastFiles: GenFile[] | null = null;
  let a11yRounds = 0;
  let phoneRounds = 0;
  let askedStuck = false; // the person is asked about stuck repairs at most once per build
  let waited = 0; // ms spent waiting for the person's answer: added to the deadline
  const deadline = () => deps.deadline + waited;

  const finish = (status: VerifyOutcome["status"], message: string): VerifyOutcome => ({
    status,
    ok: status === "passed",
    parts,
    rounds,
    errors: last?.errors ?? [],
    report: last,
    degraded: !!last?.degraded,
    security: last ? securitySummary(last, lastSecrets) : null,
    journeys: journeySummary(last),
    browser: browserSummary(last),
    browserShots: status === "passed" ? [] : cappedShots(last?.browserShots),
    audit: lastFiles ? siteAudit(lastFiles, last) : null,
    message,
  });

  for (let round = 0; ; round++) {
    if (deadline() - now() < MIN_TIME_FOR_CHECK_MS) return finish("timeout", "There was not enough time left to check the build again.");

    const project = assembleProject({ spec: input.spec, qa: "", flow: "", ...parts }, { appName: input.appName });
    const paths = project.files.map((f) => f.path);
    // a check after a repair says what the Fixer changed (its own event would come after "fixing", which callers count on)
    const changed = round > 0 ? (rounds[round - 1]?.fixed ?? []) : null;
    deps.emit({ type: "verify", status: "start", round, ...(changed ? { fixed: changed.slice(0, 12), changed: changed.length } : {}) });
    const t0 = now();
    // every step while the check runs, for the progress panel (a sandbox that cannot tell has them in its report)
    const onStep = (s: StepUpdate) => deps.emit({ type: "check", round, step: s.name, status: s.status, ...(typeof s.ms === "number" ? { ms: s.ms } : {}) });

    // ---- cheap first: a hardcoded key is repaired before any sandbox time is spent on a project that must change anyway ----
    lastSecrets = scanSecrets(project.files);
    lastFiles = project.files;
    const leaked = blockingSecrets(lastSecrets);
    // Accessibility problems the Fixer can always repair (alt text, labels, names ...) are fixed before sandbox time is spent,
    // for at most A11Y_REPAIR_ROUNDS rounds and only while a repair round is left; after that they are only reported.
    const a11y = !leaked.length && a11yRounds < A11Y_REPAIR_ROUNDS && round < maxRepairs ? a11yErrors(a11yFindings(project.files)) : [];
    if (a11y.length) a11yRounds++;
    // An App build: the bugs that only show on a phone (lib/build/app-checks.ts), also before sandbox time is spent.
    const phone = !leaked.length && !a11y.length && phoneRounds < APP_REPAIR_ROUNDS && round < maxRepairs && isAppProject(project.files) ? appErrors(appFindings(project.files)) : [];
    if (phone.length) phoneRounds++;

    // ---- one check in the sandbox (one retry when the sandbox itself fails in a way that can pass) ----
    let raw: RunnerReport | null = leaked.length
      ? { version: 1, ok: false, degraded: false, durationMs: 0, node: process.version, files: project.files.length, pages: [], steps: [{ name: "secrets", status: "failed", ms: 0, output: leaked.map((l) => `${l.file}:${l.line} ${l.rule} ${l.masked}`).join("\n") }] }
      : a11y.length
        ? { version: 1, ok: false, degraded: false, durationMs: 0, node: process.version, files: project.files.length, pages: [], steps: [{ name: "accessibility", status: "failed", ms: 0, output: a11y.map((e) => `${e.file}:${e.line} ${e.code} ${e.message}`).join("\n") }] }
        : phone.length
          ? { version: 1, ok: false, degraded: false, durationMs: 0, node: process.version, files: project.files.length, pages: [], steps: [{ name: "phone", status: "failed", ms: 0, output: phone.map((e) => `${e.file}:${e.line} ${e.code} ${e.message}`).join("\n") }] }
          : null;
    let sandboxError: SandboxError | Error | null = null;
    for (let attempt = 0; attempt < 2 && !raw; attempt++) {
      try {
        raw = await deps.sandbox.verify({ files: project.files, round, deadline: deadline(), onStep, ...(deps.browserEnforce === false ? { browserEnforce: false } : {}) });
      } catch (e) {
        sandboxError = e as Error;
        log.error("SANDBOX FAILED:", round, attempt, (e as Error).message);
        if (e instanceof SandboxError && !e.transient) break;
        if (attempt === 0 && deadline() - now() > MIN_TIME_FOR_CHECK_MS) await sleep(3000);
      }
    }
    if (!raw) return finish("infrastructure", `The build sandbox failed: ${sandboxError?.message ?? "unknown problem"}`);

    // every error, not only the MAX_ERRORS that go to the Fixer: progress is measured with the real number
    const found = leaked.length ? secretsToErrors(leaked) : a11y.length ? a11y : phone.length ? phone : parseReportAll(raw, paths);
    const errors = found.slice(0, MAX_ERRORS);
    last = { ...raw, errors };
    // what failed, in the worker log (the first errors; the Fixer gets up to MAX_ERRORS of them)
    if (found.length) log.log("CHECK ERRORS", JSON.stringify({ round, total: found.length, first: errorLines(found) }));
    const record: RoundRecord = { round, ok: raw.ok, errors: found.length, ms: now() - t0, steps: raw.steps.map((s) => ({ name: s.name, status: s.status })), fixed: [] };
    rounds.push(record);
    deps.emit({ type: "verify", status: raw.ok ? "passed" : "failed", round, errors: found.length, steps: raw.steps.map((s) => ({ name: s.name, status: s.status, ms: s.ms })), detail: raw.ok ? undefined : describeErrors(errors, 4) });

    if (raw.ok) {
      if (raw.degraded && deps.sandbox.requiresDatabase) return finish("infrastructure", "The check ran without a database, so the database steps (schema push, seed) were not proven.");
      return finish("passed", round === 0 ? "The build compiled and ran on the first check." : `The build compiled and ran after ${round} repair round(s).`);
    }

    // ---- progress: did this check get further than the last one? (only real sandbox rounds are compared) ----
    if (!leaked.length && !a11y.length && !phone.length) {
      const now2 = { passed: raw.steps.filter((x) => x.status === "ok").length, errors: found.length };
      if (prevCheck) noProgress = now2.passed > prevCheck.passed || (now2.passed === prevCheck.passed && now2.errors < prevCheck.errors) ? 0 : noProgress + 1;
      prevCheck = now2;
    }
    if (noProgress >= NO_PROGRESS_LIMIT && errors.some((e) => e.fixable)) {
      const seq = rounds.map((r) => r.errors).join(" -> ");
      // A key moment: ask the person whether one more (different) repair round is worth it, once, and only while there is time
      // for it. No answer in time = stop (the safe, cheaper choice, as without a question).
      let why = `${NO_PROGRESS_LIMIT} repair rounds in a row did not reduce the errors`;
      if (deps.ask && !askedStuck && round < maxRepairs && deadline() - now() >= MIN_TIME_FOR_FIX_MS + MIN_TIME_FOR_CHECK_MS) {
        askedStuck = true;
        const a = await deps.ask({
          question: `The repairs are stuck: ${found.length === 1 ? "1 problem is" : `${found.length} problems are`} still not fixed after ${NO_PROGRESS_LIMIT} tries (${shortProblem(errors)}). Should Agent 5 try once more in a different way, or stop now and return your tokens?`,
          options: [
            { id: STUCK_RETRY, label: "Try once more, another way" },
            { id: STUCK_STOP, label: "Stop and return my tokens" },
          ],
          defaultId: STUCK_STOP,
        });
        waited += a.waitedMs;
        log.log("STUCK QUESTION", JSON.stringify({ round, choice: a.choice, by: a.by, waitedMs: a.waitedMs }));
        if (a.choice === STUCK_RETRY) noProgress = 1; // one more round, written another way (rewrite); no progress again = stop
        else why = a.by === "you" ? "you chose to stop when the repairs were stuck" : `${why}, and there was no answer to the question within ${Math.round(a.waitedMs / 60_000)} minutes`;
      }
      if (noProgress >= NO_PROGRESS_LIMIT) {
        log.log("BUILD STOPPED EARLY", JSON.stringify({ round, errors: found.length, sequence: seq, reason: why }));
        return finish("unfixed", `Stopped early to save cost: ${why} (errors per check: ${seq}).`);
      }
    }

    // ---- not the code's fault: asking the AI to change code cannot help ----
    if (!errors.some((e) => e.fixable)) return finish("infrastructure", `The check failed for a reason the code cannot fix: ${describeErrors(errors, 3)}`);
    if (round >= maxRepairs) return finish("unfixed", `The build still fails after ${maxRepairs} repair rounds.`);
    if (deadline() - now() < MIN_TIME_FOR_FIX_MS) return finish("timeout", "There was not enough time left to repair the build.");

    // ---- repair ----
    deps.emit({ type: "verify", status: "fixing", round, errors: found.length });
    try {
      const fixable = errors.filter((e) => e.fixable);
      // the round before did not help: try another way (rewrite the failing files cleanly instead of patching them again)
      const rewrite = noProgress >= 1;
      if (rewrite) log.log("FIXER STRATEGY", JSON.stringify({ round, strategy: "rewrite", reason: "the last repair round did not reduce the errors" }));
      const fix = await requestFix(deps.callAI, parts, { spec: input.spec, errors: fixable, allErrors: found.filter((e) => e.fixable), files: project.files, attempt: round, rejected, ...(rewrite ? { rewrite: true } : {}) }, input.appName);
      rejected = fix.rejected;
      record.fixed = fix.applied;
      log.log("FIXER", JSON.stringify({ round, errors: found.length, sent: errors.length, before: rounds[round - 1]?.errors ?? null, applied: fix.applied, rejected: fix.rejected.length }));
      if (!fix.applied.length) {
        noChangeStreak++;
        if (noChangeStreak >= 2) return finish("unfixed", "The Fixer could not produce a usable change twice in a row.");
      } else noChangeStreak = 0;
      parts = fix.parts;
    } catch (e) {
      if (e instanceof AiNotConfiguredError) return finish("infrastructure", e.message);
      if (e instanceof AiUnavailableError) return finish("infrastructure", "The AI service was unavailable while repairing the build.");
      throw e;
    }
  }
}

/** The answers of the "repairs are stuck" question (a key moment, asked at most once per build). */
export const STUCK_RETRY = "retry";
export const STUCK_STOP = "stop";
/** The first problem in a few words, for the question ("app/cart/page.tsx: Type error ..."). */
function shortProblem(errors: BuildError[]): string {
  const e = errors[0];
  const where = e?.file ? `${e.file}${e.line ? `:${e.line}` : ""}: ` : "";
  const what = (e?.message ?? "").replace(/\s+/g, " ").trim();
  return `${where}${what.length > 90 ? `${what.slice(0, 90)}...` : what}${errors.length > 1 ? ", and more" : ""}`;
}

/** A human-readable report of a failed verification (kept with the draft, shown in the QA report). */
export function failureReport(o: VerifyOutcome): string {
  const lines = [`# Not verified - Build verification FAILED`, "", `Result: **${o.status}** - ${o.message}`, "", `The build was written, but it was **not delivered as finished** because it did not pass the automatic check (install, schema, type check, production build, opening every page). Nothing in this draft is confirmed to work.`, ""];
  lines.push(`## Check rounds`, "", "| Round | Result | Errors | Files changed by the Fixer |", "| --- | --- | --- | --- |");
  for (const r of o.rounds) lines.push(`| ${r.round === 0 ? "first check" : `after repair ${r.round}`} | ${r.ok ? "passed" : "failed"} | ${r.errors} | ${r.fixed.join(", ") || "-"} |`);
  if (o.errors.length) lines.push("", "## What still fails", "", describeErrors(o.errors, 15));
  if (o.journeys?.tested) lines.push("", journeyMarkdown(o.journeys));
  if (o.browser?.tested) lines.push("", browserMarkdown(o.browser));
  if (o.audit) lines.push("", auditMarkdown(o.audit));
  return lines.join("\n");
}
