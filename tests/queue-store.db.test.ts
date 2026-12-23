// Runs the REAL Prisma queue store against a REAL database (PostgreSQL or MySQL). Off by default; CI starts a database and runs:
//   QUEUE_DB_TEST=1 DATABASE_URL=... npx vitest run tests/queue-store.db.test.ts      (after `prisma db push`)
// It checks what the in-memory store cannot: that the compare-and-set claim, the owner guards and the unique (jobId, seq) key
// behave the same way in SQL, including many workers claiming at the same moment.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { answersKey, createQueue, notifyKey } from "@/lib/build/queue";
import { prismaQueueStore } from "@/lib/build/queue-store";

// Safety: this test deletes queued jobs, so it only runs against a database on this machine (CI service containers included).
const enabled = process.env.QUEUE_DB_TEST === "1" && /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "");
const tag = `t${Date.now()}`;
const queue = createQueue(prismaQueueStore, { staleMs: 60_000, maxAttempts: 2 });
const mine = (n: number) => `${tag}-h${n}`;
// claimNext takes the oldest waiting job of anyone. A test that needs its own job claims until it has it: a job an earlier test
// left waiting (the polling test's, for one) is taken out of the way first, and afterAll removes it with the others.
const claimOwn = async (workerId: string, historyId: string) => {
  for (let tries = 0; tries < 10; tries++) {
    const job = await queue.claimNext(workerId);
    if (!job) break;
    if (job.historyId === historyId) return job;
  }
  throw new Error(`the job ${historyId} was not claimed`);
};

describe.skipIf(!enabled)("prisma queue store (real database)", () => {
  beforeAll(async () => {
    // Other tests or old jobs must not be claimed by this test: it only works on a database nobody else is using.
    await db.buildJob.deleteMany({ where: { status: "QUEUED" } });
  });
  afterAll(async () => {
    const jobs = await db.buildJob.findMany({ where: { historyId: { startsWith: tag } }, select: { id: true } });
    await db.buildEvent.deleteMany({ where: { jobId: { in: jobs.flatMap((j) => [j.id, answersKey(j.id), notifyKey(j.id)]) } } });
    await db.buildJob.deleteMany({ where: { historyId: { startsWith: tag } } });
    await db.workerNode.deleteMany({ where: { id: { startsWith: tag } } });
    await db.$disconnect();
  });

  it("many workers claiming at the same moment: each job is taken exactly once", async () => {
    for (let i = 1; i <= 5; i++) await queue.enqueue({ userId: "u", historyId: mine(i), payload: { prompt: "x", tier: "STANDARD" } });
    const workers = Array.from({ length: 12 }, (_, i) => `${tag}-w${i}`);
    const claimed = (await Promise.all(workers.map((w) => queue.claimNext(w)))).filter((j) => j !== null);
    expect(claimed).toHaveLength(5);
    expect(new Set(claimed.map((j) => j!.id)).size).toBe(5);
    for (const j of claimed) expect(await db.buildJob.findUnique({ where: { id: j!.id } })).toMatchObject({ status: "RUNNING", attempts: 1 });
  });

  it("owner guards: only the owner heartbeats and finishes, and only once", async () => {
    const job = await queue.enqueue({ userId: "u", historyId: mine(10), payload: { prompt: "x", tier: "STANDARD" } });
    const got = (await queue.claimNext(`${tag}-owner`))!;
    expect(got.id).toBe(job.id);
    expect(await queue.heartbeat(job.id, `${tag}-other`)).toBe(false);
    expect(await queue.heartbeat(job.id, `${tag}-owner`)).toBe(true);
    expect(await queue.finish(job.id, `${tag}-other`, "DONE")).toBe(false);
    expect(await queue.finish(job.id, `${tag}-owner`, "DONE")).toBe(true);
    expect(await queue.finish(job.id, `${tag}-owner`, "FAILED")).toBe(false);
    expect((await db.buildJob.findUnique({ where: { id: job.id } }))!.status).toBe("DONE");
  });

  it("a stale job is requeued once, then failed", async () => {
    const job = await queue.enqueue({ userId: "u", historyId: mine(20), payload: { prompt: "x", tier: "STANDARD" } });
    await queue.claimNext(`${tag}-dead`);
    await db.buildJob.update({ where: { id: job.id }, data: { heartbeatAt: new Date(Date.now() - 10 * 60_000) } });
    expect((await queue.reapStale()).requeued.map((j) => j.id)).toContain(job.id);
    expect((await db.buildJob.findUnique({ where: { id: job.id } }))!.status).toBe("QUEUED");
    await queue.claimNext(`${tag}-dead2`);
    await db.buildJob.update({ where: { id: job.id }, data: { heartbeatAt: new Date(Date.now() - 10 * 60_000) } });
    expect((await queue.reapStale()).failed.map((j) => j.id)).toContain(job.id);
    expect((await db.buildJob.findUnique({ where: { id: job.id } }))!.status).toBe("FAILED");
  });

  it("events: ordered, unique per (job, seq), large payloads fit, polling returns only newer ones", async () => {
    const job = await queue.enqueue({ userId: "poller", historyId: mine(30), payload: { prompt: "x", tier: "STANDARD" } });
    const emit = await queue.emitter(job.id);
    const big = "x".repeat(200_000); // would not fit a MySQL TEXT column (64 KB)
    await emit({ type: "agent", agent: "spec", status: "start" });
    await emit({ type: "agent", note: big });
    await emit({ type: "agent", agent: "spec", status: "done" });
    await expect(prismaQueueStore.addEvent(job.id, 2, "{}")).rejects.toThrow(); // unique (jobId, seq)
    const p = (await queue.poll("poller", job.id, 1))!;
    expect(p.events.map((e) => e.seq)).toEqual([2, 3]);
    expect((p.events[0] as { note?: string }).note).toHaveLength(200_000);
    expect(await queue.poll("someone-else", job.id, 0)).toBeNull();
    expect(await prismaQueueStore.maxSeq(job.id)).toBe(3);
  });

  it("build questions: two answers at the same moment, only one counts; the default never overwrites it", async () => {
    await queue.enqueue({ userId: "u", historyId: mine(40), payload: { prompt: "x", tier: "STANDARD" } });
    const job = await claimOwn(`${tag}-asker`, mine(40));
    const results = await Promise.all(["retry", "stop", "retry", "stop"].map((c) => queue.answer("u", job.id, 1, c)));
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    const first = (await queue.readAnswer(job.id, 1))!;
    expect(first.by).toBe("you");
    expect(await queue.decide(job.id, 1, "stop")).toEqual(first);
    expect(await queue.decide(job.id, 2, "stop")).toEqual({ choice: "stop", by: "timeout" });
    expect((await queue.poll("u", job.id, 0))!.events).toEqual([]); // answers are not progress events
  });

  it("'Notify me by email': quick switches all land, the last one counts", async () => {
    await queue.enqueue({ userId: "u", historyId: mine(41), payload: { prompt: "x", tier: "STANDARD" } });
    const job = await claimOwn(`${tag}-mailer`, mine(41));
    for (const on of [true, false, true]) expect(await queue.setNotify("u", job.id, on)).toBe("ok");
    expect(await queue.notifyWanted(job.id)).toBe(true);
    expect(await queue.setNotify("someone-else", job.id, false)).toBe("not-found");
  });

  it("workers: a seen worker counts as alive", async () => {
    await queue.touchWorker(`${tag}-alive`, "test");
    expect(await queue.hasLiveWorker()).toBe(true);
  });
});
