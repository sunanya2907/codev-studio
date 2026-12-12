import "server-only";
import { db } from "@/lib/db";
import { refundTokens } from "@/lib/tokens";

/** A build that has been BUILDING longer than this was killed (the host stopped the function). */
export const BUILD_STALE_MS = 7 * 60 * 1000;

/**
 * Marks a running build as FAILED and gives the token back. Safe to call twice: only the call
 * that actually flips BUILDING -> FAILED refunds, so a token is never returned two times.
 */
export async function failBuild(userId: string, historyId: string, message: string): Promise<boolean> {
  const row = await db.generationHistory.findFirst({
    where: { id: historyId, userId, status: "BUILDING" },
    select: { cost: true },
  });
  const r = await db.generationHistory.updateMany({
    where: { id: historyId, userId, status: "BUILDING" },
    data: { status: "FAILED", error: message.slice(0, 500) },
  });
  if (r.count === 1) {
    await refundTokens(userId, row?.cost ?? 1);
    return true;
  }
  return false;
}

/** A job that has waited in the queue this long is given up on (no worker ever took it). */
export const QUEUE_MAX_WAIT_MS = 30 * 60 * 1000;
/** A running job whose worker has been silent this long is dead. (The workers' own cleanup acts earlier, after about 90 s.) */
export const JOB_SILENT_MS = 3 * 60 * 1000;

/**
 * Is a BUILDING history row that is older than BUILD_STALE_MS really abandoned? Builds that run in the worker can legitimately
 * take much longer than 7 minutes, so for them the job decides: waiting in the queue, or running with a recent heartbeat,
 * is alive. No job at all (a build made before the queue existed) keeps the old rule.
 */
export function isAbandoned(job: { status: string; createdAt: Date; heartbeatAt: Date | null } | null, nowMs: number): boolean {
  if (!job) return true;
  if (job.status === "RUNNING") return !job.heartbeatAt || nowMs - job.heartbeatAt.getTime() > JOB_SILENT_MS;
  if (job.status === "QUEUED") return nowMs - job.createdAt.getTime() > QUEUE_MAX_WAIT_MS;
  return true; // DONE / FAILED job but the history row never left BUILDING
}

/** Cleans up builds whose server or worker died mid-way, so no user is left charged for nothing. */
export async function reconcileStaleBuilds(userId: string): Promise<void> {
  const stale = await db.generationHistory.findMany({
    where: { userId, status: "BUILDING", createdAt: { lt: new Date(Date.now() - BUILD_STALE_MS) } },
    select: { id: true },
  });
  for (const s of stale) {
    const job = await db.buildJob.findUnique({ where: { historyId: s.id }, select: { id: true, status: true, createdAt: true, heartbeatAt: true } });
    if (!isAbandoned(job, Date.now())) continue; // the worker is still on it
    if (job && (job.status === "QUEUED" || job.status === "RUNNING")) {
      await db.buildJob.updateMany({ where: { id: job.id, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "FAILED", error: "Given up: the build was abandoned.", finishedAt: new Date() } });
    }
    await failBuild(userId, s.id, "The build did not finish because the server was interrupted. Your tokens were returned.");
  }
}
