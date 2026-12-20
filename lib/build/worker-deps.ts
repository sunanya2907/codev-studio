import "server-only";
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
import { sandboxFromEnv } from "@/lib/sandbox";
import { failAbandonedVersionJob, runVersionJob, VERSION_JOB_KIND, type VersionJobDeps } from "@/lib/build/version-job";
import { versionStore } from "@/lib/versions-db";
import { refundTokens } from "@/lib/tokens";
import { CUSTOMIZE_COST } from "@/lib/plans";
import type { JobRow } from "@/lib/build/queue";

export const newWorkerId = () => process.env.WORKER_ID?.trim() || `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;

export function runnerDeps(workerId: string): RunnerDeps {
  const { sandbox } = sandboxFromEnv();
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
    // Compile-and-run check with automatic repair; null = verification is off (see VERIFY_SANDBOX in .env.example)
    verify: sandbox
      ? (i) => verifyAndRepair({ spec: i.spec, parts: i.parts }, { sandbox, callAI: i.callAI, emit: i.emit, deadline: i.deadline, maxRepairs: Number(process.env.VERIFY_MAX_REPAIRS) || undefined, browserEnforce: browserEnforced() })
      : null,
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
  };
}

/** One worker takes both kinds of job: builds, and checks of customizations. */
export function dispatch(deps: RunnerDeps, vdeps: VersionJobDeps) {
  return {
    runJob: (job: JobRow) => (job.kind === VERSION_JOB_KIND ? runVersionJob(job, vdeps) : runJob(job, deps)),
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
