import "server-only";
// Wires the real database, billing and AI into the job runner and the worker loop.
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

export const newWorkerId = () => process.env.WORKER_ID?.trim() || `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;

export function runnerDeps(workerId: string): RunnerDeps {
  return {
    queue,
    workerId,
    generate: generateText,
    pipeline: runBuildPipeline,
    buildMaxMs: (Number(process.env.BUILD_MAX_MINUTES) || 40) * 60_000,
    failBuild,
    saveResult: async (historyId, userId, r) =>
      (
        await db.generationHistory.updateMany({
          where: { id: historyId, userId, status: "BUILDING" }, // never overwrite a build that was failed and refunded meanwhile
          data: { spec: r.spec, frontend: r.frontend, backend: r.backend, database: r.database, qa: r.qa, status: "DONE", error: null },
        })
      ).count === 1,
    report: (err) => void reportError(err, { source: "server", route: "/worker/build", method: "JOB" }),
  };
}

export function createRealWorker(opts: { workerId?: string; info?: string } = {}) {
  const workerId = opts.workerId ?? newWorkerId();
  const deps = runnerDeps(workerId);
  return createWorker({
    queue,
    workerId,
    info: opts.info,
    concurrency: Number(process.env.WORKER_CONCURRENCY) || 2,
    pollMs: Number(process.env.WORKER_POLL_MS) || 2000,
    runJob: (job) => runJob(job, deps),
    onAbandoned: (job) => failAbandonedJob(job, { queue, failBuild }),
  });
}
