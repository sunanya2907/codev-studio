// End to end, in one process, with the REAL queue logic, worker loop, job runner, pipeline and browser follower.
// Only the edges are fake: the AI (scripted), the database (in memory) and HTTP (the follower's fetch calls queue.poll).
import { beforeEach, describe, expect, it } from "vitest";
import { followBuildJob, type FollowResult } from "../app/orchestrate/followBuildJob";
import { runBuildPipeline, type PipelineResult } from "@/lib/build/pipeline";
import { failAbandonedJob, runJob, type RunnerDeps } from "@/lib/build/job-runner";
import { createQueue, type BuildQueue } from "@/lib/build/queue";
import { createWorker } from "@/lib/build/worker";
import { MemoryQueueStore } from "./memory-queue-store";
import { scriptedAI, type Script } from "./fixtures/scripted-ai";

const quiet = { log: () => {}, error: () => {} };
let clock: number;
let store: MemoryQueueStore;
let queue: BuildQueue;
let history: Map<string, { status: string; result?: PipelineResult; error?: string }>;
let refunds: string[];

beforeEach(() => {
  clock = Date.parse("2026-12-12T09:00:00Z");
  store = new MemoryQueueStore(() => new Date(clock));
  queue = createQueue(store, { now: () => new Date(clock), staleMs: 90_000 });
  history = new Map();
  refunds = [];
});

const failBuild: RunnerDeps["failBuild"] = async (_u, historyId, message) => {
  const h = history.get(historyId);
  if (!h || h.status !== "BUILDING") return false; // refund only once
  history.set(historyId, { status: "FAILED", error: message });
  refunds.push(historyId);
  return true;
};

function runnerDeps(workerId: string, script: Script = {}): RunnerDeps {
  const ai = scriptedAI(script);
  return {
    queue,
    workerId,
    generate: async (prompt, opts) => ({ text: await ai.callAI(prompt, opts), provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: false }),
    pipeline: (input, d) => runBuildPipeline(input, { ...d, sleep: async () => {} }),
    saveResult: async (historyId, _u, result) => {
      const h = history.get(historyId);
      if (!h || h.status !== "BUILDING") return false;
      history.set(historyId, { status: "DONE", result });
      return true;
    },
    failBuild,
    log: quiet,
    heartbeatMs: 5,
  };
}

/** What the web route does: reserve (here: a history row in BUILDING) and queue. */
async function submit(historyId: string) {
  history.set(historyId, { status: "BUILDING" });
  return queue.enqueue({ userId: "u1", historyId, payload: { prompt: "a corner shop with cart and admin", tier: "STANDARD", cost: 5, tokenBalance: 95 } });
}

/** What the browser does: poll the jobs endpoint (here: straight into queue.poll). */
const follow = (jobId: string, onEvent?: (e: unknown) => void): Promise<FollowResult> =>
  followBuildJob(jobId, {
    sleep: async () => {},
    runningIntervalMs: 0,
    onEvent,
    fetchFn: (async (url: string) => {
      const m = /jobs\/([^?]+)\?after=(\d+)/.exec(url)!;
      const poll = await queue.poll("u1", decodeURIComponent(m[1]), Number(m[2]));
      return poll ? new Response(JSON.stringify(poll)) : new Response("{}", { status: 404 });
    }) as unknown as typeof fetch,
  });

function startWorker(workerId: string, script: Script = {}) {
  const deps = runnerDeps(workerId, script);
  const w = createWorker({
    queue,
    workerId,
    concurrency: 2,
    pollMs: 2,
    now: () => clock,
    log: quiet,
    runJob: (job) => runJob(job, deps),
    onAbandoned: (job) => failAbandonedJob(job, { queue, failBuild, log: quiet }),
  });
  w.start();
  return w;
}

describe("a build, start to finish", () => {
  it("queued -> worker -> events -> browser sees every agent and the finished project", async () => {
    const job = await submit("h1");
    const w = startWorker("w1");
    const seen: string[] = [];
    const result = await follow(job.id, (e) => {
      const ev = e as { type: string; agent?: string; status?: string };
      seen.push(ev.type === "agent" ? `${ev.agent}:${ev.status}` : ev.type);
    });
    await w.stop(1000);

    expect(result).toMatchObject({ kind: "done", done: { historyId: "h1", tier: "STANDARD", tokenBalance: 95, qaPending: true, flowPending: true } });
    expect(seen[0]).toBe("started");
    expect(seen.at(-1)).toBe("done");
    for (const a of ["spec:start", "frontend:start", "frontend:done", "backend:done", "database:done", "spec:done"]) expect(seen).toContain(a);

    const saved = history.get("h1")!;
    expect(saved.status).toBe("DONE");
    for (const p of ["app/page.tsx", "app/dashboard/page.tsx", "app/admin/page.tsx"]) expect(saved.result!.frontend).toContain(`=== FILE: ${p} ===`); // the FULL site
    expect(refunds).toEqual([]);
    expect(store.jobs.get(job.id)!.status).toBe("DONE");
  });

  it("two builds at once both finish (concurrency)", async () => {
    const a = await submit("hA");
    const b = await submit("hB");
    const w = startWorker("w1");
    const [ra, rb] = await Promise.all([follow(a.id), follow(b.id)]);
    await w.stop(1000);
    expect([ra.kind, rb.kind]).toEqual(["done", "done"]);
    expect([history.get("hA")!.status, history.get("hB")!.status]).toEqual(["DONE", "DONE"]);
  });

  it("a part that never works fails the build: browser gets the error, refund happens exactly once, nothing half-saved", async () => {
    const job = await submit("h2");
    const w = startWorker("w1", { frontend: (_n, prompt) => (/engineer 3 of 3/.test(prompt) ? new Error("HTTP 500") : undefined) });
    const result = await follow(job.id);
    await w.stop(1000);
    expect(result).toMatchObject({ kind: "error", error: expect.stringMatching(/admin pages.*Your tokens were returned\.$/) });
    expect(history.get("h2")).toMatchObject({ status: "FAILED" });
    expect(history.get("h2")!.result).toBeUndefined();
    expect(refunds).toEqual(["h2"]);
    expect(store.jobs.get(job.id)!.status).toBe("FAILED");
  });
});

describe("a worker that dies", () => {
  it("the job is taken over by another worker and the browser still gets the finished build", async () => {
    const job = await submit("h3");
    // worker "dead" claims the job, writes one event, and then is never heard of again (no heartbeat)
    const claimed = (await queue.claimNext("dead"))!;
    await (await queue.emitter(claimed.id))({ type: "started", attempt: 1 });
    clock += 120_000; // 2 minutes of silence

    const w = startWorker("survivor");
    const result = await follow(job.id);
    await w.stop(1000);

    expect(result).toMatchObject({ kind: "done", done: { historyId: "h3" } });
    expect(history.get("h3")!.status).toBe("DONE");
    expect(store.jobs.get(job.id)).toMatchObject({ status: "DONE", attempts: 2, lockedBy: "survivor" });
    expect(refunds).toEqual([]);
  });

  it("dying twice refunds the user and tells the browser", async () => {
    const job = await submit("h4");
    await queue.claimNext("dead1");
    clock += 120_000;
    await queue.reapStale(); // attempt 1 abandoned: back in the queue
    await queue.claimNext("dead2"); // attempt 2 also dies
    clock += 120_000;

    const w = startWorker("survivor");
    const result = await follow(job.id);
    await w.stop(1000);

    expect(result).toMatchObject({ kind: "error", error: expect.stringMatching(/interrupted.*returned/) });
    expect(refunds).toEqual(["h4"]);
    expect(history.get("h4")!.status).toBe("FAILED");
    expect(store.jobs.get(job.id)!.status).toBe("FAILED");
  });

  it("a zombie that wakes up after its job was given away cannot overwrite the result or refund", async () => {
    const job = await submit("h5");
    const zombieDeps = runnerDeps("zombie");
    const gate = new Promise<void>((r) => setTimeout(r, 40));
    zombieDeps.pipeline = async () => {
      await gate; // ... still "thinking" while it is declared dead
      return { spec: "ZOMBIE", frontend: "ZOMBIE", backend: "ZOMBIE", database: "ZOMBIE", qa: "", warnings: [], qaPending: false, flowPending: false, pagesPending: false };
    };
    const claimed = (await queue.claimNext("zombie"))!;
    const zombie = runJob(claimed, zombieDeps);
    await new Promise((r) => setTimeout(r, 5));
    // the zombie's heartbeats stop mattering: the job is reaped and a healthy worker takes it
    store.jobs.get(job.id)!.heartbeatAt = new Date(clock - 200_000);
    clock += 1;
    await queue.reapStale();
    const w = startWorker("healthy");
    const result = await follow(job.id);
    await zombie;
    await w.stop(1000);

    expect(result.kind).toBe("done");
    expect(history.get("h5")!.result!.frontend).not.toContain("ZOMBIE");
    expect(refunds).toEqual([]);
  });
});
