// The worker job that checks a customization before it is saved (job kind VERIFY_VERSION; the job's historyId is the
// BuildVersion's id). Same check as a build: compile, run, user journeys, browser, attacks, with the Fixer repairing what fails.
// Passed: the version is SAVED and its (repaired) code replaces the saved build. Not passed: the version is FAILED, the saved
// build is untouched, and the customization's token is returned.
import { makeCallAI, type GenerateFn } from "@/lib/build/ai-call";
import { storedProof, type ProofRef } from "@/lib/proof";
import { evidenceOf } from "@/lib/build/evidence";
import type { BuildQueue, JobRow } from "@/lib/build/queue";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import type { RunnerDeps } from "@/lib/build/job-runner";
import { finishCheck, type VersionStore } from "@/lib/versions";

export const VERSION_JOB_KIND = "VERIFY_VERSION";

export type VersionJobDeps = {
  queue: BuildQueue;
  workerId: string;
  generate: GenerateFn;
  verify: RunnerDeps["verify"];
  store: VersionStore;
  /** Gives the customization's token back (called once, only when the check did not pass). */
  refund: (userId: string) => Promise<void>;
  maxMs?: number;
  heartbeatMs?: number;
  log?: Pick<Console, "log" | "error">;
  now?: () => number;
  /** Proof screenshots of a version that passed (lib/proof.ts). */
  storeProof?: RunnerDeps["storeProof"];
};

const verificationJson = (o: VerifyOutcome, status: "passed" | "failed", proof: ProofRef[] = []) =>
  JSON.stringify({
    status,
    outcome: o.status,
    repairs: Math.max(0, o.rounds.length - 1),
    degraded: o.degraded,
    message: o.message,
    checkedAt: new Date().toISOString(),
    security: o.security,
    journeys: o.journeys,
    browser: o.browser ?? null,
    ...(o.audit ? { audit: o.audit } : {}),
    evidence: evidenceOf(o),
    ...(proof.length ? { proof } : {}),
  });

/** One plain sentence for the person, from the check's outcome. */
export function versionFailureMessage(o: Pick<VerifyOutcome, "status" | "message" | "errors">): string {
  const first = o.errors?.[0];
  const why = first ? ` First problem: ${first.file ? `${first.file}: ` : ""}${first.message}`.slice(0, 400) : "";
  if (o.status === "infrastructure" || o.status === "timeout")
    return `Your change could not be checked because the checking service had a problem (${o.message}). It was not saved and your token was returned. Please try again in a few minutes.`;
  return `Your change did not pass the check, even after automatic repairs, so it was not saved. Your app is unchanged and your token was returned.${why}`;
}

export async function runVersionJob(job: JobRow, deps: VersionJobDeps): Promise<"SAVED" | "FAILED" | "LOST"> {
  const log = deps.log ?? console;
  const now = deps.now ?? Date.now;
  const write = await deps.queue.emitter(job.id);
  let chain: Promise<void> = Promise.resolve();
  const emit = (event: Record<string, unknown>) => {
    chain = chain.then(() => write(event)).catch((e) => log.error("EVENT WRITE FAILED:", job.id, e instanceof Error ? e.message : e));
  };
  let lost = false;
  const beat = setInterval(async () => {
    try {
      if (!(await deps.queue.heartbeat(job.id, deps.workerId))) lost = true;
    } catch (e) {
      log.error("HEARTBEAT FAILED:", job.id, e instanceof Error ? e.message : e);
    }
  }, deps.heartbeatMs ?? 15_000);

  const fail = async (message: string, verification: string | null) => {
    const r = await finishCheck(deps.store, job.historyId, { ok: false, error: message, verification });
    if (r === "FAILED") await deps.refund(job.userId); // only the call that flipped CHECKING -> FAILED refunds
    emit({ type: "error", error: message });
    await chain;
    await deps.queue.finish(job.id, deps.workerId, "FAILED", message);
    return "FAILED" as const;
  };

  try {
    const v = await deps.store.getById(job.historyId);
    if (!v || v.status !== "CHECKING" || v.userId !== job.userId) {
      await deps.queue.finish(job.id, deps.workerId, "FAILED", "version not waiting for a check");
      return "FAILED";
    }
    emit({ type: "started", attempt: job.attempts, versionId: v.id, number: v.number });
    if (!deps.verify) return await fail("Your change could not be checked because checking is turned off on this server. It was not saved and your token was returned.", null);

    const deadline = now() + (deps.maxMs ?? 30 * 60_000);
    const { callAI } = makeCallAI({ generate: deps.generate, deadline, userId: job.userId, purpose: "customize", shouldAbort: () => lost });
    const outcome = await deps.verify({ buildId: v.historyId, spec: v.spec, parts: { frontend: v.frontend, backend: v.backend, database: v.database }, deadline, emit, callAI });
    if (lost) return "LOST";
    if (!outcome.ok) return await fail(versionFailureMessage(outcome), verificationJson(outcome, "failed"));

    const proof = await storedProof(deps.storeProof, v.id, outcome.report?.proofShots);
    const r = await finishCheck(deps.store, v.id, { ok: true, parts: outcome.parts, verification: verificationJson(outcome, "passed", proof) });
    if (r !== "SAVED") {
      await deps.queue.finish(job.id, deps.workerId, "FAILED", "the version was changed meanwhile");
      return "FAILED";
    }
    const repairs = Math.max(0, outcome.rounds.length - 1);
    emit({ type: "done", versionId: v.id, number: v.number, historyId: v.historyId, agent: v.agent, repairs, verified: true });
    await chain;
    await deps.queue.finish(job.id, deps.workerId, "DONE", null);
    return "SAVED";
  } catch (e) {
    if (lost) return "LOST";
    log.error("VERSION CHECK CRASHED:", job.id, e instanceof Error ? e.stack || e.message : e);
    return await fail("Your change could not be checked because of an unexpected error. It was not saved and your token was returned.", null);
  } finally {
    clearInterval(beat);
  }
}

/** A version check whose worker died twice: reject the version and return the token, once. */
export async function failAbandonedVersionJob(job: JobRow, deps: Pick<VersionJobDeps, "queue" | "store" | "refund" | "log">): Promise<void> {
  const message = "Your change could not be checked because the server was interrupted. It was not saved and your token was returned.";
  try {
    if ((await finishCheck(deps.store, job.historyId, { ok: false, error: message, verification: null })) === "FAILED") await deps.refund(job.userId);
    await (await deps.queue.emitter(job.id))({ type: "error", error: message });
  } catch (e) {
    (deps.log ?? console).error("FAILING ABANDONED VERSION CHECK FAILED:", job.id, e instanceof Error ? e.message : e);
  }
}
