import "server-only";
import { proofStoreFromEnv, storeProofShots } from "@/lib/proof";
// Wires the real database, billing and AI into the job runner and the worker loop.
import { browserEnforced } from "@/lib/build/browser";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { db } from "@/lib/db";
import { generateText } from "@/lib/ai";
import { failBuild } from "@/lib/builds";
import { reportError } from "@/lib/debug-agent";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { failAbandonedJob, runJob, type RunnerDeps } from "@/lib/build/job-runner";
import { queue } from "@/lib/build/queue-store";
import { createWorker } from "@/lib/build/worker";
import { verifyAndRepair } from "@/lib/build/verify-loop";
import { checkPartsEarly, earlyCheckFromEnv } from "@/lib/build/early-check";
import { sandboxFromEnv } from "@/lib/sandbox";
import { failAbandonedVersionJob, runVersionJob, VERSION_JOB_KIND, type VersionJobDeps } from "@/lib/build/version-job";
import { versionStore } from "@/lib/versions-db";
import { refundTokens } from "@/lib/tokens";
import { CUSTOMIZE_COST } from "@/lib/plans";
import type { JobRow } from "@/lib/build/queue";
import { meterSandbox, type SandboxRunRecord } from "@/lib/build/metered-sandbox";
import { withCostScope, type CostScope } from "@/lib/cost-scope";
import { buildEmail, emailConfigured } from "@/lib/build-notify";

export const newWorkerId = () => process.env.WORKER_ID?.trim() || `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;

/** Every sandbox run is saved with its build and job (SandboxRun): the sandbox time per build (lib/costs.ts). */
export const recordSandboxRun = async (r: SandboxRunRecord): Promise<void> => {
  await db.sandboxRun.create({ data: { historyId: r.scope.historyId ?? null, jobId: r.scope.jobId ?? null, mode: r.mode, ms: Math.max(0, Math.round(r.ms)), ok: r.ok, error: r.error ?? null } });
};

export function runnerDeps(workerId: string): RunnerDeps {
  const selected = sandboxFromEnv();
  const sandbox = selected.sandbox ? meterSandbox(selected.sandbox, selected.mode, recordSandboxRun) : null;
  // the quick type check before the full check: only before a real check, and only with its package cache (npm run early-check:prepare)
  const early = sandbox ? earlyCheckFromEnv() : null;
  return {
    queue,
    workerId,
    generate: generateText,
    pipeline: runBuildPipeline,
    buildMaxMs: (Number(process.env.BUILD_MAX_MINUTES) || 40) * 60_000,
    failBuild,
    saveResult: async (historyId, userId, r, verification) =>
      (
        await db.generationHistory.updateMany({
          where: { id: historyId, userId, status: "BUILDING" }, // never overwrite a build that was failed and refunded meanwhile
          data: { spec: r.spec, frontend: r.frontend, backend: r.backend, database: r.database, qa: r.qa, status: "DONE", error: null, verification: verification ? JSON.stringify(verification) : null },
        })
      ).count === 1,
    report: (err) => void reportError(err, { source: "server", route: "/worker/build", method: "JOB" }),
    storeProof: proofStorer(),
    // "Notify me by email" (lib/build-notify.ts): the same SMTP as the sign-in codes; without it nothing is sent
    notify: async (userId, what, info) => {
      if (!emailConfigured(process.env)) return;
      const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
      if (!user?.email) return;
      const { subject, text } = buildEmail(what, info, process.env);
      const nodemailer = (await import("nodemailer")).default;
      await nodemailer.createTransport(process.env.EMAIL_SERVER!.trim()).sendMail({ from: process.env.EMAIL_FROM!.trim(), to: user.email, subject, text });
    },
    // Compile-and-run check with automatic repair; null = verification is off (see VERIFY_SANDBOX in .env.example)
    verify: sandbox
      ? (i) => verifyAndRepair({ spec: i.spec, parts: i.parts }, { sandbox, callAI: i.callAI, emit: i.emit, deadline: i.deadline, ask: i.ask, maxRepairs: Number(process.env.VERIFY_MAX_REPAIRS) || undefined, browserEnforce: browserEnforced() })
      : null,
    // ... and right before it, the quick type check with repairs part by part (lib/build/early-check.ts); null = not on this server
    earlyCheck: early ? async (i) => (await checkPartsEarly({ spec: i.spec, parts: i.parts }, { check: early, callAI: i.callAI, emit: i.emit, deadline: i.deadline })).parts : null,
    // The code of a build that could not be verified stays visible as a draft (the row is closed and refunded right after)
    saveDraft: async (historyId, userId, d) => {
      await db.generationHistory.updateMany({ where: { id: historyId, userId, status: "BUILDING" }, data: { spec: d.spec, frontend: d.frontend, backend: d.backend, database: d.database, qa: d.qa, verification: d.verification ? JSON.stringify(d.verification) : null } });
    },
  };
}

/** Deps of the job that checks a customization before it is saved (see lib/build/version-job.ts). */
export function versionJobDeps(workerId: string, verify: RunnerDeps["verify"]): VersionJobDeps {
  return {
    queue,
    workerId,
    generate: generateText,
    verify,
    store: versionStore,
    refund: (userId) => refundTokens(userId, CUSTOMIZE_COST),
    maxMs: (Number(process.env.VERSION_CHECK_MAX_MINUTES) || 30) * 60_000,
    storeProof: proofStorer(),
  };
}

/** Proof screenshots go to the sandbox's bucket (VERIFY_BUCKET, proofs/<id>/); without a bucket, builds simply have none. */
function proofStorer(): RunnerDeps["storeProof"] {
  const store = proofStoreFromEnv();
  return store ? (id, shots) => storeProofShots(id, shots, store) : undefined;
}

/**
 * The build a job's costs belong to. A build job writes into its history row (job.historyId); the check of a customization
 * has the VERSION's id there, so its build is looked up. Never throws: without it the costs are still recorded, just without the build.
 */
export async function costScopeOf(job: JobRow, versionHistoryId: (versionId: string) => Promise<string | null> = defaultVersionHistoryId): Promise<CostScope> {
  if (job.kind !== VERSION_JOB_KIND) return { jobId: job.id, historyId: job.historyId };
  try {
    return { jobId: job.id, historyId: await versionHistoryId(job.historyId) };
  } catch {
    return { jobId: job.id, historyId: null };
  }
}
const defaultVersionHistoryId = async (versionId: string) =>
  (await db.buildVersion.findUnique({ where: { id: versionId }, select: { historyId: true } }))?.historyId ?? null;

/** One worker takes both kinds of job: builds, and checks of customizations. Each runs inside its cost scope. */
export function dispatch(deps: RunnerDeps, vdeps: VersionJobDeps, scopeOf: (job: JobRow) => Promise<CostScope> = (job) => costScopeOf(job)) {
  return {
    runJob: async (job: JobRow) => {
      const scope = await scopeOf(job);
      return withCostScope(scope, () => (job.kind === VERSION_JOB_KIND ? runVersionJob(job, vdeps) : runJob(job, deps)));
    },
    onAbandoned: (job: JobRow) => (job.kind === VERSION_JOB_KIND ? failAbandonedVersionJob(job, vdeps) : failAbandonedJob(job, { queue, failBuild })),
  };
}

export function createRealWorker(opts: { workerId?: string; info?: string } = {}) {
  const workerId = opts.workerId ?? newWorkerId();
  const deps = runnerDeps(workerId);
  const jobs = dispatch(deps, versionJobDeps(workerId, deps.verify));
  return createWorker({
    queue,
    workerId,
    info: opts.info,
    concurrency: Number(process.env.WORKER_CONCURRENCY) || 2,
    pollMs: Number(process.env.WORKER_POLL_MS) || 2000,
    runJob: jobs.runJob,
    onAbandoned: jobs.onAbandoned,
  });
}
