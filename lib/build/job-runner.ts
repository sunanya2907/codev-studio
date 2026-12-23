// Runs ONE claimed build job: keeps the heartbeat alive, writes progress events in order, saves the result (or refunds),
// and lets go when another worker has taken the job over. Storage, billing and the pipeline are injected (tests use fakes;
// lib/build/worker-deps.ts wires the real ones).
import { JobAbortedError, makeCallAI, type CallAI, type GenerateFn } from "@/lib/build/ai-call";
import { storedProof, type ProofRef } from "@/lib/proof";
import type { ProofShot } from "@/lib/build/verify-types";
import { evidenceOf, type VerifyEvidence } from "@/lib/build/evidence";
import type { Parts } from "@/lib/build/fixes";
import type { runBuildPipeline, PipelineResult } from "@/lib/build/pipeline";
import type { BuildQueue, JobRow } from "@/lib/build/queue";
import type { SecuritySummary } from "@/lib/build/security/gate";
import type { JourneySummary } from "@/lib/build/journeys";
import type { BrowserSummary } from "@/lib/build/browser";
import type { SiteAudit } from "@/lib/build/audit";
import type { AskUser, BrowserShot } from "@/lib/build/verify-types";
import { failureReport, type VerifyOutcome } from "@/lib/build/verify-loop";
import { AiUnavailableError } from "@/lib/ai/types";
import { parseBuildKind, type BuildKind } from "@/lib/app-mode";
import { stageLogger } from "@/lib/build/stage-log";
import type { BuildMailInfo, BuildMailKind } from "@/lib/build-notify";

/** Put in front of the QA report of a paid build that was delivered WITHOUT being compiled and run (verification switched off). */
export const UNVERIFIED_NOTICE =
  "> **NOT VERIFIED.** This build was not compiled or run by the build sandbox (verification is switched off on this server), so it may contain errors that only show when you run it.\n\n";

export type VerifyInput = {
  buildId: string;
  spec: string;
  parts: Parts;
  deadline: number;
  emit: (event: Record<string, unknown>) => void;
  /** The build's AI call (it stops by itself when this worker loses the job). */
  callAI: CallAI;
  /** Asks the person (progress panel) and waits for the answer, at most ASK_WAIT_MS; the build's clock does not run meanwhile. */
  ask?: AskUser;
};

/** How long a build waits for the person's answer before it takes the safe default. */
export const ASK_WAIT_MS = 10 * 60_000;

/** What the user is told when a build is not delivered because it did not pass verification. */
export function verifyFailureMessage(o: Pick<VerifyOutcome, "status" | "rounds" | "message">): string {
  const repairs = Math.max(0, o.rounds.length - 1);
  if (o.status === "infrastructure") return `The website was written, but it could not be checked because the verification service had a problem (${o.message.replace(/\s+/g, " ").slice(0, 160)}). It was not delivered. Your tokens were returned. Please try again in a few minutes.`;
  if (o.status === "timeout") return `The website was written, but there was not enough time to finish checking and repairing it (${repairs} repair round(s) were done). It was not delivered as finished. Your tokens were returned, and the unfinished code is kept as a draft in your history.`;
  return `The website was written, but it still did not pass the automatic compile-and-run check after ${repairs} repair round(s), so it was not delivered as finished. Your tokens were returned, and the unfinished code is kept as a draft in your history.`;
}

export type JobPayload = {
  prompt: string;
  tier: string;
  /** What the build cost (tokens) and the user's balance after the charge: shown in the UI when the build is done. */
  cost: number;
  tokenBalance: number;
  /** "app": an App build (lib/app-mode.ts); older jobs without it are websites */
  kind: BuildKind;
};

/** What is saved with the build (GenerationHistory.verification, JSON): the proof behind "verified", or why it is not. */
export type VerificationRecord = {
  status: "passed" | "failed" | "skipped";
  /** the verify loop's own result (passed / unfixed / infrastructure / timeout) */
  outcome?: VerifyOutcome["status"];
  repairs?: number;
  degraded?: boolean;
  message?: string;
  checkedAt: string;
  security?: SecuritySummary | null;
  journeys?: JourneySummary | null;
  browser?: BrowserSummary | null;
  /** Screenshots of failed browser checks: FAILED drafts only (at most 6, about 400 KB), never on a DONE build. */
  browserShots?: BrowserShot[];
  /** Accessibility (WCAG basics), SEO and JavaScript-per-page findings of the delivered code. */
  audit?: SiteAudit | null;
  /** The details behind the verdict (steps, probes with evidence, dependency findings, repair rounds): the documents' proof. */
  evidence?: VerifyEvidence;
  /** Screenshots of the main pages of a build that passed, stored in Cloud Storage (lib/proof.ts): their names, not the images. */
  proof?: ProofRef[];
};

export type RunnerDeps = {
  queue: BuildQueue;
  workerId: string;
  generate: GenerateFn;
  pipeline: typeof runBuildPipeline;
  /** BUILDING -> DONE with the result. false when the history row is no longer BUILDING (it was failed and refunded meanwhile). */
  saveResult: (historyId: string, userId: string, result: PipelineResult, verification?: VerificationRecord | null) => Promise<boolean>;
  /** BUILDING -> FAILED and refund, once. */
  failBuild: (userId: string, historyId: string, message: string) => Promise<boolean>;
  /**
   * Compile-and-run check with repair (sandbox + Fixer). null/undefined = verification is OFF: paid builds are then delivered
   * with a visible NOT VERIFIED notice. Free builds are never verified (they are a compact live preview, not a full project).
   */
  verify?: ((input: VerifyInput) => Promise<VerifyOutcome>) | null;
  /**
   * The early type check (lib/build/early-check.ts), right before `verify`: the new code is type-checked in seconds and each part
   * with errors is repaired at once with small requests. Returns the parts to check. null/undefined = off on this server.
   */
  earlyCheck?: ((input: VerifyInput) => Promise<Parts>) | null;
  /** Keeps the code of a build that failed verification as a draft (the row is still BUILDING; failBuild closes it right after). */
  saveDraft?: (historyId: string, userId: string, draft: { spec: string; frontend: string; backend: string; database: string; qa: string; verification?: VerificationRecord | null }) => Promise<void>;
  /** Stores the proof screenshots of a record that passed (lib/proof.ts); returns their names. Optional: no bucket = no screenshots. */
  storeProof?: (recordId: string, shots: ProofShot[]) => Promise<ProofRef[]>;
  report?: (err: unknown) => void;
  log?: Pick<Console, "log" | "error">;
  heartbeatMs?: number;
  /** Time budget of one build. */
  buildMaxMs?: number;
  now?: () => number;
  /** "Notify me by email": sends one email to the build's owner (lib/build-notify.ts). Only called when they turned it on. */
  notify?: (userId: string, what: BuildMailKind, info: BuildMailInfo) => Promise<void>;
  /** Questions during the build: how long to wait for an answer (default ASK_WAIT_MS) and how often to look for it. */
  askWaitMs?: number;
  askPollMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type RunOutcome = "DONE" | "FAILED" | "LOST";

export function parsePayload(raw: unknown): JobPayload | null {
  const p = raw as Partial<JobPayload> | null;
  if (!p || typeof p.prompt !== "string" || !p.prompt.trim() || typeof p.tier !== "string") return null;
  return { prompt: p.prompt, tier: p.tier, cost: Number(p.cost) || 1, tokenBalance: Number(p.tokenBalance) || 0, kind: parseBuildKind(p.kind) };
}

export async function runJob(job: JobRow, deps: RunnerDeps): Promise<RunOutcome> {
  const { queue, workerId } = deps;
  const log = deps.log ?? console;
  const now = deps.now ?? Date.now;
  const payload = parsePayload(job.payload);

  // ---- events: written one after the other, so a poller can never see event 3 before event 2 ----
  // (and one STAGE line in this worker's log per stage change, so the terminal shows the same progress as the browser)
  const write = await queue.emitter(job.id);
  const stage = stageLogger(job.historyId, log, now);
  let chain: Promise<void> = Promise.resolve();
  const emit = (event: Record<string, unknown>) => {
    stage(event);
    chain = chain.then(() => write(event)).catch((e) => log.error("EVENT WRITE FAILED:", job.id, e instanceof Error ? e.message : e));
  };
  const flush = () => chain;

  // ---- "Notify me by email": only when the person turned it on (they can switch it any time while the build runs) ----
  const mail = async (what: BuildMailKind, extra: Partial<BuildMailInfo> = {}) => {
    if (!deps.notify || !payload) return;
    try {
      if (!(await queue.notifyWanted(job.id))) return;
      await deps.notify(job.userId, what, { kind: payload.kind, idea: payload.prompt, ...extra });
      log.log("BUILD EMAIL", JSON.stringify({ job: job.id, what }));
    } catch (e) {
      log.error("BUILD EMAIL FAILED:", job.id, e instanceof Error ? e.message : e); // an email problem never changes the build
    }
  };

  // ---- heartbeat: proves this worker is alive; false = another worker owns the job now ----
  let lost = false;
  const beat = setInterval(async () => {
    try {
      if (!(await queue.heartbeat(job.id, workerId))) lost = true;
    } catch (e) {
      log.error("HEARTBEAT FAILED:", job.id, e instanceof Error ? e.message : e); // a database hiccup is not a lost lock
    }
  }, deps.heartbeatMs ?? 15_000);

  try {
    if (!payload) {
      const msg = "This build job is damaged and cannot run. Your tokens were returned.";
      await deps.failBuild(job.userId, job.historyId, msg);
      emit({ type: "error", error: msg });
      await flush();
      await queue.finish(job.id, workerId, "FAILED", "invalid payload");
      return "FAILED";
    }

    const limitMs = deps.buildMaxMs ?? 40 * 60_000;
    emit({ type: "started", attempt: job.attempts, limitMs }); // the panel shows the limit ("max 40 min")
    // The build's clock. Waiting for the person's answer moves it on, so a question never eats the build's time (the AI calls
    // read it at every call).
    const clock = { deadline: now() + limitMs };
    const deadline = clock.deadline;
    const { callAI, providersUsed } = makeCallAI({
      generate: deps.generate,
      get deadline() {
        return clock.deadline;
      },
      userId: job.userId,
      purpose: "build",
      shouldAbort: () => lost,
    });

    // ---- a question to the person: shown in the progress panel; the first answer counts (theirs, or the default after the wait) ----
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let asked = 0;
    const ask: AskUser = async (q) => {
      const qid = ++asked;
      const waitMs = deps.askWaitMs ?? ASK_WAIT_MS;
      const t0 = now();
      emit({ type: "question", qid, question: q.question, options: q.options, defaultId: q.defaultId, waitMs });
      await flush();
      void mail("question", { question: q.question, minutes: waitMs / 60_000 });
      let got = null as Awaited<ReturnType<BuildQueue["readAnswer"]>>;
      while (!lost && now() - t0 < waitMs) {
        got = await queue.readAnswer(job.id, qid).catch(() => null);
        if (got) break;
        await sleep(deps.askPollMs ?? 3_000);
      }
      if (!got) got = lost ? { choice: q.defaultId, by: "timeout" as const } : await queue.decide(job.id, qid, q.defaultId);
      const choice = q.options.some((o) => o.id === got!.choice) ? got.choice : q.defaultId;
      const waitedMs = Math.max(0, now() - t0);
      clock.deadline += waitedMs;
      emit({ type: "answered", qid, choice, label: q.options.find((o) => o.id === choice)?.label ?? choice, by: got.by, waitedMs });
      log.log("USER ANSWER", JSON.stringify({ job: job.id, qid, choice, by: got.by, waitedMs }));
      return { choice, by: got.by, waitedMs };
    };

    try {
      let result = await deps.pipeline({ buildId: job.historyId, prompt: payload.prompt, tier: payload.tier, kind: payload.kind, deadline }, { callAI, emit, log });
      if (lost) return "LOST"; // somebody else runs this job now: do not save or refund anything

      // ---- prove it: compile it, run it, repair it. A paid build is only DONE when the LAST check passed. ----
      let verified: { status: "passed" | "skipped"; repairs?: number; degraded?: boolean } | undefined;
      let security: SecuritySummary | null = null;
      let journeys: JourneySummary | null = null;
      let browser: BrowserSummary | null = null;
      let audit: SiteAudit | null = null;
      let verification: VerificationRecord | null = null;
      const checkedAt = () => new Date().toISOString();
      if (payload.tier !== "FREE") {
        if (deps.verify) {
          // the quick type check first, while the problems are few and cheap to fix (it never fails a build by itself)
          let parts: Parts = { frontend: result.frontend, backend: result.backend, database: result.database };
          if (deps.earlyCheck) {
            try {
              parts = await deps.earlyCheck({ buildId: job.historyId, spec: result.spec, parts, deadline, emit, callAI });
            } catch (e) {
              if (lost || e instanceof JobAbortedError) throw e;
              log.error("EARLY CHECK FAILED:", job.id, e instanceof Error ? e.message : e);
            }
            if (lost) return "LOST";
          }
          const outcome = await deps.verify({ buildId: job.historyId, spec: result.spec, parts, deadline: clock.deadline, emit, callAI, ask });
          if (lost) return "LOST";
          if (!outcome.ok) {
            const message = verifyFailureMessage(outcome);
            log.error("BUILD NOT VERIFIED:", job.id, outcome.status, outcome.message);
            try {
              await deps.saveDraft?.(job.historyId, job.userId, { spec: result.spec, ...outcome.parts, qa: failureReport(outcome), verification: { status: "failed", outcome: outcome.status, message: outcome.message, repairs: Math.max(0, outcome.rounds.length - 1), checkedAt: checkedAt(), security: outcome.security, journeys: outcome.journeys, browser: outcome.browser, ...(outcome.audit ? { audit: outcome.audit } : {}), evidence: evidenceOf(outcome), ...(outcome.browserShots?.length ? { browserShots: outcome.browserShots } : {}) } });
            } catch (e) {
              log.error("SAVING THE DRAFT FAILED:", job.id, e instanceof Error ? e.message : e); // the refund must still happen
            }
            await deps.failBuild(job.userId, job.historyId, message); // flips the row and refunds, once
            emit({ type: "error", error: message });
            await flush();
            await mail("failed", { message });
            await queue.finish(job.id, workerId, "FAILED", message);
            return "FAILED";
          }
          result = { ...result, ...outcome.parts };
          verified = { status: "passed", repairs: Math.max(0, outcome.rounds.length - 1), degraded: outcome.degraded };
          security = outcome.security;
          journeys = outcome.journeys;
          browser = outcome.browser ?? null;
          verification = { status: "passed", outcome: outcome.status, repairs: verified.repairs, degraded: outcome.degraded, message: outcome.message, checkedAt: checkedAt(), security, journeys, browser, ...(outcome.audit ? { audit: outcome.audit } : {}), evidence: evidenceOf(outcome) };
          // proof screenshots of the passing site (a storage problem never changes the build)
          const proof = await storedProof(deps.storeProof, job.historyId, outcome.report?.proofShots);
          if (proof.length) verification = { ...verification, proof };
          audit = outcome.audit ?? null;
          if (security?.blocked) log.log("BUILD SECURITY GATE: not publishable", job.id, JSON.stringify(security.reasons));
        } else {
          result = { ...result, qa: UNVERIFIED_NOTICE + result.qa };
          verified = { status: "skipped" };
          verification = { status: "skipped", checkedAt: checkedAt() };
          emit({ type: "verify", status: "skipped" });
        }
      }

      const saved = await deps.saveResult(job.historyId, job.userId, result, verification);
      if (!saved) {
        // The history row was closed (and refunded) while we were working, e.g. by the stale-build cleanup.
        emit({ type: "error", error: "This build was cancelled before it finished. Your tokens were returned." });
        await flush();
        await queue.finish(job.id, workerId, "FAILED", "history row no longer BUILDING");
        return "FAILED";
      }
      emit({
        // Slim on purpose: the project itself is in the history row, the browser loads it from there.
        type: "done",
        historyId: job.historyId,
        tier: payload.tier,
        tokenBalance: payload.tokenBalance,
        qaPending: result.qaPending,
        flowPending: result.flowPending,
        pagesPending: result.pagesPending,
        aiProviders: providersUsed,
        ...(verified ? { verified } : {}),
        // what the security gate found (probes, dependency audit, secrets). blocked = must not be published until fixed.
        ...(security ? { security } : {}),
        // what real users could do on the running site; the full list is saved with the build (verification)
        ...(journeys ? { journeys: { tested: journeys.tested, passed: journeys.passed, failed: journeys.failed, skipped: journeys.skipped, warnings: journeys.warnings } } : {}),
        // what a real browser could do (counts only; enforced = false: failures were reported but did not count)
        // accessibility / SEO / page weight (counts only; the findings are saved with the build)
        ...(audit ? { audit: { a11yBlocking: audit.accessibility.blocking, a11yWarnings: audit.accessibility.warnings, seo: audit.seo.findings.length, overBudget: audit.performance.overBudget.map((p) => p.route), budgetKb: audit.performance.budgetKb } } : {}),
        ...(browser ? { browser: { tested: browser.tested, enforced: browser.enforced, passed: browser.passed, failed: browser.failed, skipped: browser.skipped, warnings: browser.warnings } } : {}),
      });
      await flush();
      await mail("done");
      await queue.finish(job.id, workerId, "DONE");
      return "DONE";
    } catch (err) {
      if (lost || err instanceof JobAbortedError) return "LOST";
      log.error("BUILD FAILED:", job.id, err, err instanceof AiUnavailableError ? err.reason : "");
      deps.report?.(err);
      const message = `${err instanceof AiUnavailableError ? err.message : err instanceof Error && err.message ? err.message : "The build failed."} Your tokens were returned.`;
      await deps.failBuild(job.userId, job.historyId, message); // flips the row and refunds, once
      emit({ type: "error", error: message });
      await flush();
      await mail("failed", { message });
      await queue.finish(job.id, workerId, "FAILED", message);
      return "FAILED";
    }
  } finally {
    clearInterval(beat);
    await flush();
  }
}

/** A job whose worker died twice: the user gets the token back and the browser an error event. */
export async function failAbandonedJob(job: JobRow, deps: Pick<RunnerDeps, "queue" | "failBuild" | "log">): Promise<void> {
  const message = "The build did not finish because the server was interrupted. Your tokens were returned.";
  try {
    await deps.failBuild(job.userId, job.historyId, message);
    await (await deps.queue.emitter(job.id))({ type: "error", error: message });
  } catch (e) {
    (deps.log ?? console).error("FAILING ABANDONED JOB FAILED:", job.id, e instanceof Error ? e.message : e);
  }
}
