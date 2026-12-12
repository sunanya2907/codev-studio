import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, type BuildQueue, type JobRow } from "@/lib/build/queue";
import { createWorker } from "@/lib/build/worker";
import { MemoryQueueStore } from "./memory-queue-store";

const quiet = { log: () => {}, error: () => {} };
let t: number;
let store: MemoryQueueStore;
let queue: BuildQueue;
const add = (n: number) => queue.enqueue({ userId: "u", historyId: `h${n}`, payload: { prompt: "x", tier: "STANDARD" } });
const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};

beforeEach(() => {
  t = Date.parse("2026-12-12T10:00:00Z");
  store = new MemoryQueueStore(() => new Date(t));
  queue = createQueue(store, { now: () => new Date(t), staleMs: 90_000 });
});

function worker(runJob: (j: JobRow) => Promise<unknown>, over: Partial<Parameters<typeof createWorker>[0]> = {}) {
  return createWorker({ queue, workerId: "w1", runJob, onAbandoned: async () => {}, concurrency: 2, now: () => t, log: quiet, ...over });
}

describe("worker loop", () => {
  it("announces itself on the first pass (so the web app sees a live worker)", async () => {
    expect(await queue.hasLiveWorker()).toBe(false);
    await worker(async () => {}).tick();
    expect(await queue.hasLiveWorker()).toBe(true);
  });

  it("runs at most `concurrency` jobs at once and picks up more when one finishes", async () => {
    for (let i = 1; i <= 4; i++) { await add(i); t += 1; }
    const gates = [gate(), gate(), gate(), gate()];
    let started = 0;
    const w = worker(() => gates[started++].p);
    await w.tick();
    expect(w.running()).toBe(2);
    expect(started).toBe(2);
    await w.tick(); // still full
    expect(started).toBe(2);
    gates[0].open();
    await new Promise((r) => setTimeout(r, 5));
    await w.tick();
    expect(started).toBe(3);
    gates.forEach((g) => g.open());
  });

  it("two workers never run the same job", async () => {
    for (let i = 1; i <= 6; i++) { await add(i); t += 1; }
    const seen: string[] = [];
    const run = async (j: JobRow) => void seen.push(j.id);
    const a = worker(run, { workerId: "a", concurrency: 6 });
    const b = worker(run, { workerId: "b", concurrency: 6 });
    await Promise.all([a.tick(), b.tick()]);
    expect(new Set(seen).size).toBe(6);
    expect(seen).toHaveLength(6);
  });

  it("a crashing job does not stop the worker", async () => {
    await add(1);
    t += 1;
    await add(2);
    const err = vi.fn();
    const ran: string[] = [];
    const w = worker(async (j) => { ran.push(j.historyId); if (j.historyId === "h1") throw new Error("kaboom"); }, { log: { log: () => {}, error: err } });
    await w.tick();
    await new Promise((r) => setTimeout(r, 5));
    expect(ran.sort()).toEqual(["h1", "h2"]);
    expect(err).toHaveBeenCalled();
    expect(w.running()).toBe(0);
  });

  it("cleans up after a dead worker: requeues once, then fails and calls onAbandoned", async () => {
    await add(1);
    await queue.claimNext("dead-worker");
    t += 91_000;
    const abandoned = vi.fn<(job: JobRow) => Promise<void>>(async () => {});
    const idle = worker(async () => {}, { concurrency: 1, onAbandoned: abandoned });
    // the requeued job is claimed by this worker in the same pass; it never finishes (a hung job)
    const g = gate();
    const w = worker(() => g.p, { onAbandoned: abandoned });
    await w.tick();
    expect(w.running()).toBe(1); // attempt 2 started here
    t += 91_000; // that attempt also stops sending heartbeats
    const w2 = worker(async () => {}, { workerId: "w2", onAbandoned: abandoned });
    await w2.tick();
    expect(abandoned).toHaveBeenCalledTimes(1);
    expect(abandoned.mock.calls[0][0]).toMatchObject({ historyId: "h1" });
    void idle;
    g.open();
  });

  it("stop() waits for running jobs and takes no new ones", async () => {
    await add(1);
    const g = gate();
    const w = worker(() => g.p);
    await w.tick();
    let stopped = false;
    const stopping = w.stop(5000).then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(stopped).toBe(false); // still waiting for the job
    await add(2);
    await w.tick();
    expect(w.running()).toBe(1); // job 2 was not taken
    g.open();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("stop() gives up after the grace time (the job is then picked up by another worker)", async () => {
    await add(1);
    const w = worker(() => new Promise(() => {}));
    await w.tick();
    const t0 = Date.now();
    await w.stop(50);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("start() survives a database error and keeps going", async () => {
    await add(1);
    const real = store.oldestQueued.bind(store);
    let calls = 0;
    store.oldestQueued = async () => { if (++calls === 1) throw new Error("db down"); return real(); };
    const ran: string[] = [];
    const w = worker(async (j) => void ran.push(j.id), { pollMs: 5, log: { log: () => {}, error: () => {} } });
    w.start();
    await new Promise((r) => setTimeout(r, 120));
    await w.stop(100);
    expect(ran).toHaveLength(1);
  });
});
