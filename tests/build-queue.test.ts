import { beforeEach, describe, expect, it } from "vitest";
import { MAX_EVENTS_PER_POLL, createQueue } from "@/lib/build/queue";
import { MemoryQueueStore } from "./memory-queue-store";

let t: Date;
let store: MemoryQueueStore;
let q: ReturnType<typeof createQueue>;
const tick = (ms: number) => (t = new Date(t.getTime() + ms));
const add = (userId = "u1", historyId = `h${Math.random()}`) => q.enqueue({ userId, historyId, payload: { prompt: "shop" } });

beforeEach(() => {
  t = new Date("2026-12-12T10:00:00Z");
  store = new MemoryQueueStore(() => t);
  q = createQueue(store, { now: () => t, staleMs: 90_000, workerOnlineMs: 60_000, maxAttempts: 2 });
});

describe("claiming", () => {
  it("hands out the oldest job first, each job once", async () => {
    const a = await add("u1", "h1");
    tick(1000);
    const b = await add("u2", "h2");
    expect((await q.claimNext("w1"))!.id).toBe(a.id);
    expect((await q.claimNext("w2"))!.id).toBe(b.id);
    expect(await q.claimNext("w3")).toBeNull();
  });

  it("two workers racing for one job: exactly one wins", async () => {
    await add();
    const [x, y] = await Promise.all([q.claimNext("w1"), q.claimNext("w2")]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
  });

  it("moves on to the next job when it loses the race for one", async () => {
    const a = await add("u1", "h1");
    tick(1);
    const b = await add("u1", "h2");
    const realClaim = store.claim.bind(store);
    let first = true;
    store.claim = async (id, w, now) => {
      if (first) {
        first = false;
        await realClaim(id, "other-worker", now); // somebody else took job a between our read and our write
        return false;
      }
      return realClaim(id, w, now);
    };
    const got = await q.claimNext("me");
    expect(got!.id).toBe(b.id);
    expect(store.jobs.get(a.id)!.lockedBy).toBe("other-worker");
  });

  it("counts attempts and marks the job running", async () => {
    await add();
    const j = (await q.claimNext("w1"))!;
    expect(j).toMatchObject({ status: "RUNNING", attempts: 1, lockedBy: "w1" });
  });
});

describe("ownership of a running job", () => {
  it("only the owner can heartbeat and finish", async () => {
    await add();
    const j = (await q.claimNext("w1"))!;
    expect(await q.heartbeat(j.id, "w2")).toBe(false);
    expect(await q.finish(j.id, "w2", "DONE")).toBe(false);
    expect(await q.heartbeat(j.id, "w1")).toBe(true);
    expect(await q.finish(j.id, "w1", "DONE")).toBe(true);
    expect(await q.finish(j.id, "w1", "FAILED")).toBe(false); // finishing twice does nothing
    expect(store.jobs.get(j.id)!.status).toBe("DONE");
  });
});

describe("dead workers", () => {
  it("leaves jobs with a fresh heartbeat alone", async () => {
    await add();
    const j = (await q.claimNext("w1"))!;
    tick(60_000);
    await q.heartbeat(j.id, "w1");
    tick(60_000);
    expect(await q.reapStale()).toEqual({ requeued: [], failed: [] });
  });

  it("puts a job back in the queue once, then fails it (so the caller can refund)", async () => {
    await add();
    const j = (await q.claimNext("w1"))!;
    tick(91_000);
    const r1 = await q.reapStale();
    expect(r1.requeued.map((x) => x.id)).toEqual([j.id]);
    expect(store.jobs.get(j.id)!.status).toBe("QUEUED");

    const again = (await q.claimNext("w2"))!;
    expect(again.attempts).toBe(2);
    tick(91_000);
    const r2 = await q.reapStale();
    expect(r2.failed.map((x) => x.id)).toEqual([j.id]);
    expect(store.jobs.get(j.id)).toMatchObject({ status: "FAILED", error: expect.stringMatching(/stopped responding/) });
  });

  it("a zombie worker that wakes up later cannot touch the job any more", async () => {
    await add();
    const j = (await q.claimNext("zombie"))!;
    tick(91_000);
    await q.reapStale();
    await q.claimNext("healthy");
    expect(await q.heartbeat(j.id, "zombie")).toBe(false);
    expect(await q.finish(j.id, "zombie", "DONE")).toBe(false);
    expect(store.jobs.get(j.id)).toMatchObject({ status: "RUNNING", lockedBy: "healthy" });
  });
});

describe("events and polling", () => {
  it("numbers events from 1 and continues after a restart", async () => {
    const j = await add();
    const emit = await q.emitter(j.id);
    await emit({ type: "agent", agent: "spec", status: "start" });
    await emit({ type: "agent", agent: "spec", status: "done" });
    const emit2 = await q.emitter(j.id); // the job was picked up again
    await emit2({ type: "agent", agent: "spec", status: "start" });
    expect((store.events.get(j.id) ?? []).map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("returns only events after the given number, with the job status", async () => {
    const j = await add("u1", "h1");
    const claimed = (await q.claimNext("w1"))!;
    const emit = await q.emitter(j.id);
    await emit({ type: "agent", agent: "frontend", status: "start" });
    await emit({ type: "agent", agent: "frontend", status: "done" });
    const p1 = (await q.poll("u1", j.id, 0))!;
    expect(p1).toMatchObject({ status: "RUNNING", position: null, last: 2, final: false });
    expect(p1.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(p1.events[0]).toMatchObject({ type: "agent", agent: "frontend", status: "start" });
    const p2 = (await q.poll("u1", j.id, 2))!;
    expect(p2.events).toEqual([]);
    expect(p2.last).toBe(2); // the cursor never moves backwards
    await emit({ type: "done", historyId: "h1" });
    await q.finish(claimed.id, "w1", "DONE");
    const p3 = (await q.poll("u1", j.id, 2))!;
    expect(p3).toMatchObject({ status: "DONE", final: true, last: 3 });
    expect(p3.events[0]).toMatchObject({ type: "done" });
  });

  it("tells how long ago each event was written and when the worker last sent its heartbeat", async () => {
    const j = await add("u1", "h1");
    const claimed = (await q.claimNext("w1"))!; // the claim is the first heartbeat
    const emit = await q.emitter(j.id);
    await emit({ type: "agent", agent: "spec", status: "start" });
    tick(5000);
    await emit({ type: "agent", agent: "spec", status: "done" });
    tick(2000);
    const p = (await q.poll("u1", j.id, 0))!;
    expect(p.events.map((e) => e.ago)).toEqual([7000, 2000]);
    expect(p.beatAgoMs).toBe(7000);
    await q.heartbeat(claimed.id, "w1");
    expect((await q.poll("u1", j.id, 2))!.beatAgoMs).toBe(0);
    const waiting = await add("u2", "h2"); // a job in the queue has no heartbeat to tell
    expect((await q.poll("u2", waiting.id, 0))!.beatAgoMs).toBeNull();
  });

  it("never shows a job to another user", async () => {
    const j = await add("u1");
    expect(await q.poll("u2", j.id, 0)).toBeNull();
    expect(await q.poll("u1", "nope", 0)).toBeNull();
  });

  it("tells a waiting job its place in the line", async () => {
    const a = await add("u1", "h1");
    tick(1);
    const b = await add("u2", "h2");
    tick(1);
    const c = await add("u3", "h3");
    expect((await q.poll("u1", a.id, 0))!.position).toBe(1);
    expect((await q.poll("u2", b.id, 0))!.position).toBe(2);
    expect((await q.poll("u3", c.id, 0))!.position).toBe(3);
  });

  it("a finished job with a long event list is not final until every page was read", async () => {
    const j = await add("u1");
    const claimed = (await q.claimNext("w1"))!;
    const emit = await q.emitter(j.id);
    for (let i = 0; i < MAX_EVENTS_PER_POLL + 5; i++) await emit({ type: "agent", i });
    await q.finish(claimed.id, "w1", "DONE");
    const first = (await q.poll("u1", j.id, 0))!;
    expect(first.events).toHaveLength(MAX_EVENTS_PER_POLL);
    expect(first.final).toBe(false);
    const second = (await q.poll("u1", j.id, first.last))!;
    expect(second.events).toHaveLength(5);
    expect(second.final).toBe(true);
  });

  it("survives a damaged event line", async () => {
    const j = await add("u1");
    await store.addEvent(j.id, 1, "{not json");
    expect((await q.poll("u1", j.id, 0))!.events[0]).toMatchObject({ type: "unknown", seq: 1 });
  });
});

describe("workers and housekeeping", () => {
  it("knows whether a worker is alive", async () => {
    expect(await q.hasLiveWorker()).toBe(false);
    await q.touchWorker("w1", "render");
    expect(await q.hasLiveWorker()).toBe(true);
    tick(61_000);
    expect(await q.hasLiveWorker()).toBe(false);
    await q.touchWorker("w1");
    expect(await q.hasLiveWorker()).toBe(true);
  });

  it("prunes old events and finished jobs, keeps recent and unfinished ones", async () => {
    const old = await add("u1", "h-old");
    const claimed = (await q.claimNext("w1"))!;
    await (await q.emitter(old.id))({ type: "agent" });
    await q.finish(claimed.id, "w1", "DONE");
    const running = await add("u1", "h-run");
    await q.claimNext("w1");
    tick(31 * 86_400_000);
    const recent = await add("u1", "h-new");
    await (await q.emitter(recent.id))({ type: "agent" });
    const r = await q.prune();
    expect(r).toEqual({ events: 1, jobs: 1 });
    expect(store.jobs.has(old.id)).toBe(false);
    expect(store.jobs.has(running.id)).toBe(true); // unfinished jobs are never pruned
    expect(store.events.get(recent.id)).toHaveLength(1);
  });
});
