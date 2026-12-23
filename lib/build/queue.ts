// The build queue: pure logic over a small store interface (lib/build/queue-store.ts is the Prisma implementation,
// tests/build-queue.test.ts uses an in-memory one). No database or "server-only" import here.
//
// Life of a job:  QUEUED -> (a worker claims it) RUNNING -> DONE | FAILED
// A worker that dies stops sending heartbeats; reapStale() then puts its job back in the queue (attempt 2) or, when
// the attempts are used up, fails it so the caller can refund the user.

export type JobStatus = "QUEUED" | "RUNNING" | "DONE" | "FAILED";

export type JobRow = {
  id: string;
  userId: string;
  historyId: string;
  kind: string;
  status: JobStatus;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  heartbeatAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  error: string | null;
  createdAt: Date;
};

export type EventRow = { seq: number; data: string; createdAt?: Date };

export interface QueueStore {
  insertJob(data: { userId: string; historyId: string; kind: string; payload: unknown; maxAttempts: number }): Promise<JobRow>;
  getJob(id: string): Promise<JobRow | null>;
  getJobByHistory(historyId: string): Promise<JobRow | null>;
  oldestQueued(): Promise<JobRow | null>;
  /** QUEUED -> RUNNING for this worker and attempts + 1. false when another worker was faster. */
  claim(id: string, workerId: string, now: Date): Promise<boolean>;
  /** Only while the job is RUNNING and still locked by this worker. */
  heartbeat(id: string, workerId: string, now: Date): Promise<boolean>;
  finish(id: string, workerId: string, status: "DONE" | "FAILED", error: string | null, now: Date): Promise<boolean>;
  staleRunning(before: Date): Promise<JobRow[]>;
  requeue(id: string, expectedLockedBy: string | null): Promise<boolean>;
  failStale(id: string, expectedLockedBy: string | null, error: string, now: Date): Promise<boolean>;
  addEvent(jobId: string, seq: number, data: string): Promise<void>;
  maxSeq(jobId: string): Promise<number>;
  eventsAfter(jobId: string, after: number, limit: number): Promise<EventRow[]>;
  queuedBefore(createdAt: Date): Promise<number>;
  upsertWorker(id: string, now: Date, info: string | null): Promise<void>;
  workersSeenSince(since: Date): Promise<number>;
  deleteOldEvents(before: Date): Promise<number>;
  deleteOldJobs(before: Date): Promise<number>;
}

export type QueueOptions = {
  now?: () => Date;
  /** A RUNNING job without a heartbeat for this long is considered dead. */
  staleMs?: number;
  /** A worker not seen for this long is considered offline. */
  workerOnlineMs?: number;
  maxAttempts?: number;
};

export type JobPoll = {
  jobId: string;
  status: JobStatus;
  /** 1 = next in line. null when the job is not waiting. */
  position: number | null;
  /** `ago`: how long ago (ms) the event was written, so the browser can place it on its own clock (a page opened later too). */
  events: ({ seq: number; ago?: number } & Record<string, unknown>)[];
  last: number;
  /** The job is over and every event has been returned: stop polling. */
  final: boolean;
  /** ms since the worker running the job last sent its heartbeat (null when the job is not running). */
  beatAgoMs: number | null;
};

export const MAX_EVENTS_PER_POLL = 200;

export function createQueue(store: QueueStore, opts: QueueOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const staleMs = opts.staleMs ?? 90_000;
  const workerOnlineMs = opts.workerOnlineMs ?? 60_000;
  const maxAttempts = opts.maxAttempts ?? 2;

  return {
    enqueue: (input: { userId: string; historyId: string; kind?: string; payload: unknown }) =>
      store.insertJob({ userId: input.userId, historyId: input.historyId, kind: input.kind ?? "BUILD", payload: input.payload, maxAttempts }),

    /** Takes the oldest waiting job. Several workers can call this at once: only one of them gets each job. */
    async claimNext(workerId: string): Promise<JobRow | null> {
      for (let tries = 0; tries < 5; tries++) {
        const job = await store.oldestQueued();
        if (!job) return null;
        if (await store.claim(job.id, workerId, now())) return { ...job, status: "RUNNING", lockedBy: workerId, attempts: job.attempts + 1 };
        // lost the race for this job: look at the next one
      }
      return null;
    },

    heartbeat: (id: string, workerId: string) => store.heartbeat(id, workerId, now()),

    finish: (id: string, workerId: string, status: "DONE" | "FAILED", error: string | null = null) => store.finish(id, workerId, status, error, now()),

    /**
     * Dead workers: their jobs go back to the queue, or fail when the attempts are used up.
     * Returns the failed jobs: the caller refunds those users and tells them.
     */
    async reapStale(): Promise<{ requeued: JobRow[]; failed: JobRow[] }> {
      const requeued: JobRow[] = [];
      const failed: JobRow[] = [];
      for (const job of await store.staleRunning(new Date(now().getTime() - staleMs))) {
        if (job.attempts < job.maxAttempts) {
          if (await store.requeue(job.id, job.lockedBy)) requeued.push(job);
        } else if (await store.failStale(job.id, job.lockedBy, "The worker running this build stopped responding.", now())) {
          failed.push(job);
        }
      }
      return { requeued, failed };
    },

    /** Event writer for ONE job. A single writer per job, so seq is a plain counter (continues after a restart). */
    async emitter(jobId: string): Promise<(event: Record<string, unknown>) => Promise<void>> {
      let seq = await store.maxSeq(jobId);
      return async (event) => {
        seq += 1;
        await store.addEvent(jobId, seq, JSON.stringify(event));
      };
    },

    /** One poll of the progress endpoint. null = no such job for this user. */
    async poll(userId: string, jobId: string, after: number): Promise<JobPoll | null> {
      const job = await store.getJob(jobId);
      if (!job || job.userId !== userId) return null;
      // Status FIRST, events second: a job that is already over has written all its events before it changed status,
      // so "over" + "events read afterwards" can never miss the last event.
      const over = job.status === "DONE" || job.status === "FAILED";
      const rows = await store.eventsAfter(jobId, Math.max(0, Math.floor(after) || 0), MAX_EVENTS_PER_POLL);
      const t = now().getTime();
      const events = rows.map((r) => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(r.data);
        } catch {
          parsed = { type: "unknown" };
        }
        return { ...parsed, seq: r.seq, ...(r.createdAt ? { ago: Math.max(0, t - new Date(r.createdAt).getTime()) } : {}) };
      });
      const last = rows.length ? rows[rows.length - 1].seq : Math.max(0, Math.floor(after) || 0);
      return {
        jobId,
        status: job.status,
        position: job.status === "QUEUED" ? (await store.queuedBefore(job.createdAt)) + 1 : null,
        events,
        last,
        final: over && rows.length < MAX_EVENTS_PER_POLL,
        beatAgoMs: job.status === "RUNNING" && job.heartbeatAt ? Math.max(0, t - new Date(job.heartbeatAt).getTime()) : null,
      };
    },

    touchWorker: (id: string, info: string | null = null) => store.upsertWorker(id, now(), info),

    /** Is at least one worker alive? The web app refuses builds (before charging) when not. */
    async hasLiveWorker(): Promise<boolean> {
      return (await store.workersSeenSince(new Date(now().getTime() - workerOnlineMs))) > 0;
    },

    /** Housekeeping: events after 7 days, finished jobs after 30 days. */
    async prune(): Promise<{ events: number; jobs: number }> {
      const t = now().getTime();
      return {
        events: await store.deleteOldEvents(new Date(t - 7 * 86_400_000)),
        jobs: await store.deleteOldJobs(new Date(t - 30 * 86_400_000)),
      };
    },

    getJobByHistory: (historyId: string) => store.getJobByHistory(historyId),

    // ---- questions during a build (lib/build/job-runner.ts asks, the person answers through POST /api/orchestrate/jobs/<id>/answer)
    // Each question has ONE answer slot: event number <qid> under the key answersKey(jobId) in the same events table (no new
    // table). The table's unique (jobId, seq) makes the first answer win: the person's, or the worker's default after the wait.

    /** The person answers question `qid` of their own RUNNING job. */
    async answer(userId: string, jobId: string, qid: number, choice: string): Promise<"ok" | "not-found" | "closed" | "taken"> {
      const job = await store.getJob(jobId);
      if (!job || job.userId !== userId) return "not-found";
      if (job.status !== "RUNNING") return "closed";
      if (await readSlot(jobId, qid)) return "taken";
      try {
        await store.addEvent(answersKey(jobId), qid, JSON.stringify({ choice, by: "you" }));
        return "ok";
      } catch {
        return "taken"; // the unique (jobId, seq): someone (the wait running out) was first
      }
    },

    // ---- "Notify me by email" (lib/build-notify.ts): every switch is one more event under notifyKey(jobId); the last one counts ----

    /** The person turns email on or off for their own build (waiting or running). */
    async setNotify(userId: string, jobId: string, on: boolean): Promise<"ok" | "not-found" | "closed"> {
      const job = await store.getJob(jobId);
      if (!job || job.userId !== userId) return "not-found";
      if (job.status === "DONE" || job.status === "FAILED") return "closed";
      for (let tries = 0; ; tries++) {
        try {
          await store.addEvent(notifyKey(jobId), (await store.maxSeq(notifyKey(jobId))) + 1, JSON.stringify({ on }));
          return "ok";
        } catch (e) {
          if (tries >= 2) throw e; // two switches at the same moment took the same number: try the next one
        }
      }
    },

    /** Did the person ask for email about this build (the last switch)? */
    async notifyWanted(jobId: string): Promise<boolean> {
      const last = await store.maxSeq(notifyKey(jobId));
      if (!last) return false;
      const row = (await store.eventsAfter(notifyKey(jobId), last - 1, 1))[0];
      try {
        return !!row && (JSON.parse(row.data) as { on?: unknown }).on === true;
      } catch {
        return false;
      }
    },

    /** The answer to question `qid`, or null while there is none. */
    readAnswer: (jobId: string, qid: number) => readSlot(jobId, qid),

    /** The wait is over: the worker fills the slot with the default. Returns the answer that counts (the person may have been first). */
    async decide(jobId: string, qid: number, choice: string): Promise<SlotAnswer> {
      try {
        await store.addEvent(answersKey(jobId), qid, JSON.stringify({ choice, by: "timeout" }));
      } catch {
        /* the person answered at the last second */
      }
      return (await readSlot(jobId, qid)) ?? { choice, by: "timeout" };
    },
  };

  async function readSlot(jobId: string, qid: number): Promise<SlotAnswer | null> {
    const row = (await store.eventsAfter(answersKey(jobId), qid - 1, 1))[0];
    if (!row || row.seq !== qid) return null;
    try {
      const v = JSON.parse(row.data) as { choice?: unknown; by?: unknown };
      return typeof v.choice === "string" ? { choice: v.choice, by: v.by === "you" ? "you" : "timeout" } : null;
    } catch {
      return null;
    }
  }
}

/** Where the answers of a job's questions are kept (event rows under this key; the progress poll never reads them). */
export const answersKey = (jobId: string) => `${jobId}:answers`;
/** Where the person's "Notify me by email" switches for a job are kept (the last one counts). */
export const notifyKey = (jobId: string) => `${jobId}:notify`;
export type SlotAnswer = { choice: string; by: "you" | "timeout" };

export type BuildQueue = ReturnType<typeof createQueue>;
