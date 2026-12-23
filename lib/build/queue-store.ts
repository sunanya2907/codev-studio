import "server-only";
// Prisma implementation of the queue store. Every method is ONE query with the guard in its WHERE clause, so it behaves
// the same on PostgreSQL and MySQL (no SKIP LOCKED, no raw SQL): claiming is "update ... where status = QUEUED" and
// only the worker whose update changed a row owns the job.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { createQueue, type JobRow, type QueueStore } from "@/lib/build/queue";

const asRow = (j: {
  id: string; userId: string; historyId: string; kind: string; status: string; payload: Prisma.JsonValue; attempts: number; maxAttempts: number;
  lockedBy: string | null; heartbeatAt: Date | null; startedAt: Date | null; finishedAt: Date | null; error: string | null; createdAt: Date;
}): JobRow => ({ ...j, status: j.status as JobRow["status"] });

export const prismaQueueStore: QueueStore = {
  async insertJob(d) {
    return asRow(await db.buildJob.create({ data: { userId: d.userId, historyId: d.historyId, kind: d.kind, maxAttempts: d.maxAttempts, payload: d.payload as Prisma.InputJsonValue } }));
  },
  async getJob(id) {
    const j = await db.buildJob.findUnique({ where: { id } });
    return j ? asRow(j) : null;
  },
  async getJobByHistory(historyId) {
    const j = await db.buildJob.findUnique({ where: { historyId } });
    return j ? asRow(j) : null;
  },
  async oldestQueued() {
    const j = await db.buildJob.findFirst({ where: { status: "QUEUED" }, orderBy: { createdAt: "asc" } });
    return j ? asRow(j) : null;
  },
  async claim(id, workerId, now) {
    const r = await db.buildJob.updateMany({
      where: { id, status: "QUEUED" },
      data: { status: "RUNNING", lockedBy: workerId, heartbeatAt: now, startedAt: now, attempts: { increment: 1 } },
    });
    return r.count === 1;
  },
  async heartbeat(id, workerId, now) {
    return (await db.buildJob.updateMany({ where: { id, status: "RUNNING", lockedBy: workerId }, data: { heartbeatAt: now } })).count === 1;
  },
  async finish(id, workerId, status, error, now) {
    return (await db.buildJob.updateMany({ where: { id, status: "RUNNING", lockedBy: workerId }, data: { status, error: error ? error.slice(0, 2000) : null, finishedAt: now } })).count === 1;
  },
  async staleRunning(before) {
    return (await db.buildJob.findMany({ where: { status: "RUNNING", heartbeatAt: { lt: before } }, take: 50 })).map(asRow);
  },
  async requeue(id, expectedLockedBy) {
    return (await db.buildJob.updateMany({ where: { id, status: "RUNNING", lockedBy: expectedLockedBy }, data: { status: "QUEUED", lockedBy: null } })).count === 1;
  },
  async failStale(id, expectedLockedBy, error, now) {
    return (await db.buildJob.updateMany({ where: { id, status: "RUNNING", lockedBy: expectedLockedBy }, data: { status: "FAILED", error, finishedAt: now } })).count === 1;
  },
  async addEvent(jobId, seq, data) {
    await db.buildEvent.create({ data: { jobId, seq, data } });
  },
  async maxSeq(jobId) {
    return (await db.buildEvent.aggregate({ where: { jobId }, _max: { seq: true } }))._max.seq ?? 0;
  },
  async eventsAfter(jobId, after, limit) {
    return db.buildEvent.findMany({ where: { jobId, seq: { gt: after } }, orderBy: { seq: "asc" }, take: limit, select: { seq: true, data: true, createdAt: true } });
  },
  async queuedBefore(createdAt) {
    return db.buildJob.count({ where: { status: "QUEUED", createdAt: { lt: createdAt } } });
  },
  async upsertWorker(id, now, info) {
    await db.workerNode.upsert({ where: { id }, create: { id, lastSeenAt: now, info }, update: { lastSeenAt: now, info } });
  },
  async workersSeenSince(since) {
    return db.workerNode.count({ where: { lastSeenAt: { gte: since } } });
  },
  async deleteOldEvents(before) {
    return (await db.buildEvent.deleteMany({ where: { createdAt: { lt: before } } })).count;
  },
  async deleteOldJobs(before) {
    return (await db.buildJob.deleteMany({ where: { status: { in: ["DONE", "FAILED"] }, finishedAt: { lt: before } } })).count;
  },
};

export const queue = createQueue(prismaQueueStore, {
  staleMs: Number(process.env.BUILD_JOB_STALE_MS) || 90_000,
  maxAttempts: Number(process.env.BUILD_JOB_MAX_ATTEMPTS) || 2,
});
