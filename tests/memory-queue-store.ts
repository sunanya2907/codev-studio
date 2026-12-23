// In-memory QueueStore with the same guards as the Prisma store (every write checks status / owner), for tests.
import type { EventRow, JobRow, QueueStore } from "@/lib/build/queue";

export class MemoryQueueStore implements QueueStore {
  jobs = new Map<string, JobRow>();
  events = new Map<string, { seq: number; data: string; createdAt: Date }[]>();
  workers = new Map<string, Date>();
  private n = 0;
  constructor(private clock: () => Date) {}

  async insertJob(d: { userId: string; historyId: string; kind: string; payload: unknown; maxAttempts: number }) {
    const job: JobRow = { id: `job${++this.n}`, userId: d.userId, historyId: d.historyId, kind: d.kind, status: "QUEUED", payload: d.payload, attempts: 0, maxAttempts: d.maxAttempts, lockedBy: null, heartbeatAt: null, startedAt: null, finishedAt: null, error: null, createdAt: this.clock() };
    this.jobs.set(job.id, job);
    return { ...job };
  }
  async getJob(id: string) {
    const j = this.jobs.get(id);
    return j ? { ...j } : null;
  }
  async getJobByHistory(historyId: string) {
    const j = [...this.jobs.values()].find((x) => x.historyId === historyId);
    return j ? { ...j } : null;
  }
  async oldestQueued() {
    const q = [...this.jobs.values()].filter((j) => j.status === "QUEUED").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return q[0] ? { ...q[0] } : null;
  }
  async claim(id: string, workerId: string, now: Date) {
    const j = this.jobs.get(id);
    if (!j || j.status !== "QUEUED") return false;
    Object.assign(j, { status: "RUNNING", lockedBy: workerId, heartbeatAt: now, startedAt: now, attempts: j.attempts + 1 });
    return true;
  }
  async heartbeat(id: string, workerId: string, now: Date) {
    const j = this.jobs.get(id);
    if (!j || j.status !== "RUNNING" || j.lockedBy !== workerId) return false;
    j.heartbeatAt = now;
    return true;
  }
  async finish(id: string, workerId: string, status: "DONE" | "FAILED", error: string | null, now: Date) {
    const j = this.jobs.get(id);
    if (!j || j.status !== "RUNNING" || j.lockedBy !== workerId) return false;
    Object.assign(j, { status, error, finishedAt: now });
    return true;
  }
  async staleRunning(before: Date) {
    return [...this.jobs.values()].filter((j) => j.status === "RUNNING" && j.heartbeatAt && j.heartbeatAt < before).map((j) => ({ ...j }));
  }
  async requeue(id: string, expectedLockedBy: string | null) {
    const j = this.jobs.get(id);
    if (!j || j.status !== "RUNNING" || j.lockedBy !== expectedLockedBy) return false;
    Object.assign(j, { status: "QUEUED", lockedBy: null });
    return true;
  }
  async failStale(id: string, expectedLockedBy: string | null, error: string, now: Date) {
    const j = this.jobs.get(id);
    if (!j || j.status !== "RUNNING" || j.lockedBy !== expectedLockedBy) return false;
    Object.assign(j, { status: "FAILED", error, finishedAt: now });
    return true;
  }
  async addEvent(jobId: string, seq: number, data: string) {
    const list = this.events.get(jobId) ?? [];
    if (list.some((e) => e.seq === seq)) throw new Error("unique constraint (jobId, seq)");
    list.push({ seq, data, createdAt: this.clock() });
    this.events.set(jobId, list);
  }
  async maxSeq(jobId: string) {
    return Math.max(0, ...(this.events.get(jobId) ?? []).map((e) => e.seq));
  }
  async eventsAfter(jobId: string, after: number, limit: number): Promise<EventRow[]> {
    return (this.events.get(jobId) ?? []).filter((e) => e.seq > after).sort((a, b) => a.seq - b.seq).slice(0, limit).map(({ seq, data, createdAt }) => ({ seq, data, createdAt }));
  }
  async queuedBefore(createdAt: Date) {
    return [...this.jobs.values()].filter((j) => j.status === "QUEUED" && j.createdAt < createdAt).length;
  }
  async upsertWorker(id: string, now: Date) {
    this.workers.set(id, now);
  }
  async workersSeenSince(since: Date) {
    return [...this.workers.values()].filter((d) => d >= since).length;
  }
  async deleteOldEvents(before: Date) {
    let n = 0;
    for (const [id, list] of this.events) {
      const keep = list.filter((e) => e.createdAt >= before);
      n += list.length - keep.length;
      this.events.set(id, keep);
    }
    return n;
  }
  async deleteOldJobs(before: Date) {
    let n = 0;
    for (const [id, j] of this.jobs) if ((j.status === "DONE" || j.status === "FAILED") && j.finishedAt && j.finishedAt < before) { this.jobs.delete(id); n++; }
    return n;
  }
}
