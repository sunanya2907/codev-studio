// The worker loop: stay visible (WorkerNode heartbeat), clean up after dead workers, take jobs while there is capacity.
// Used by worker/index.ts (a separate process, e.g. a Render background worker) and, in development, by lib/build/inline.ts.
import type { BuildQueue, JobRow } from "@/lib/build/queue";

export type WorkerDeps = {
  queue: BuildQueue;
  workerId: string;
  runJob: (job: JobRow) => Promise<unknown>;
  onAbandoned: (job: JobRow) => Promise<void>;
  concurrency?: number;
  pollMs?: number;
  info?: string;
  log?: Pick<Console, "log" | "error">;
  now?: () => number;
};

export function createWorker(deps: WorkerDeps) {
  const { queue, workerId } = deps;
  const log = deps.log ?? console;
  const now = deps.now ?? Date.now;
  const concurrency = Math.max(1, deps.concurrency ?? 2);
  const pollMs = deps.pollMs ?? 2000;
  const active = new Set<Promise<unknown>>();
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastTouch = -Infinity;
  let lastReap = -Infinity;
  let lastPrune = now(); // not right at start-up

  /** One pass of the loop. Exported for tests; start() calls it again and again. */
  async function tick(): Promise<void> {
    const t = now();
    if (t - lastTouch >= 15_000) {
      await queue.touchWorker(workerId, deps.info ?? null);
      lastTouch = t;
    }
    if (t - lastReap >= 30_000) {
      lastReap = t;
      const { requeued, failed } = await queue.reapStale();
      for (const j of requeued) log.log("JOB REQUEUED (worker stopped responding):", j.id, "attempt", j.attempts);
      for (const j of failed) {
        log.error("JOB FAILED (worker stopped twice):", j.id);
        await deps.onAbandoned(j);
      }
    }
    if (t - lastPrune >= 3_600_000) {
      lastPrune = t;
      const r = await queue.prune();
      if (r.events || r.jobs) log.log("PRUNED", JSON.stringify(r));
    }
    while (!stopping && active.size < concurrency) {
      const job = await queue.claimNext(workerId);
      if (!job) break;
      log.log("JOB STARTED", job.id, "attempt", job.attempts);
      const p: Promise<unknown> = deps
        .runJob(job)
        .catch((e) => log.error("JOB CRASHED:", job.id, e instanceof Error ? e.stack || e.message : e))
        .finally(() => active.delete(p));
      active.add(p);
    }
  }

  function start(): void {
    const loop = async () => {
      let wait = pollMs;
      try {
        await tick();
      } catch (e) {
        log.error("WORKER TICK FAILED:", e instanceof Error ? e.message : e);
        wait = Math.min(pollMs * 5, 15_000); // database trouble: do not hammer it
      }
      if (!stopping) timer = setTimeout(loop, wait);
    };
    void loop();
  }

  /** Stop taking jobs and wait (up to graceMs) for the running ones. Whatever is left is picked up by another worker. */
  async function stop(graceMs = 60_000): Promise<void> {
    stopping = true;
    if (timer) clearTimeout(timer);
    await Promise.race([Promise.allSettled([...active]), new Promise((r) => setTimeout(r, graceMs))]);
  }

  return { tick, start, stop, running: () => active.size };
}
