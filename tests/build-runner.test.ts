import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError } from "@/lib/ai/types";
import type { AiAttempt, AiResult } from "@/lib/ai/types";
import { failAbandonedJob, parsePayload, runJob, type RunnerDeps } from "@/lib/build/job-runner";
import { createQueue, type BuildQueue, type JobRow } from "@/lib/build/queue";
import type { PipelineResult } from "@/lib/build/pipeline";
import { MemoryQueueStore } from "./memory-queue-store";

const quiet = { log: () => {}, error: () => {} };
const RESULT: PipelineResult = { spec: "S", frontend: "F", backend: "B", database: "D", qa: "Q", warnings: [], qaPending: true, flowPending: true, pagesPending: false };
const PAYLOAD = { prompt: "a shop", tier: "STANDARD", cost: 5, tokenBalance: 42 };
const AI_OK = async (): Promise<AiResult> => ({ text: "x", provider: "gemini", model: "m", attempts: [] as AiAttempt[], tokensIn: 1, tokensOut: 1, truncated: false });

let store: MemoryQueueStore;
let queue: BuildQueue;
let job: JobRow;

async function setup(payload: unknown = PAYLOAD) {
  store = new MemoryQueueStore(() => new Date());
  queue = createQueue(store, { staleMs: 90_000 });
  await queue.enqueue({ userId: "u1", historyId: "h1", payload });
  job = (await queue.claimNext("w1"))!;
}
const eventsOf = () => (store.events.get(job.id) ?? []).sort((a, b) => a.seq - b.seq).map((e) => JSON.parse(e.data) as Record<string, unknown>);

function deps(over: Partial<RunnerDeps> = {}) {
  const saveResult = vi.fn<RunnerDeps["saveResult"]>(async () => true);
  const failBuild = vi.fn<RunnerDeps["failBuild"]>(async () => true);
  const d: RunnerDeps = {
    queue,
    workerId: "w1",
    generate: AI_OK,
    pipeline: async (_in, { emit }) => {
      emit({ type: "agent", agent: "frontend", status: "start" });
      emit({ type: "agent", agent: "frontend", status: "done" });
      return RESULT;
    },
    saveResult,
    failBuild,
    log: quiet,
    heartbeatMs: 10_000,
    ...over,
  };
  return { d, saveResult, failBuild };
}

beforeEach(() => setup());

describe("a build that works", () => {
  it("saves the result, writes a SLIM done event (no code) and marks the job DONE", async () => {
    const { d, saveResult, failBuild } = deps();
    expect(await runJob(job, d)).toBe("DONE");
    expect(saveResult).toHaveBeenCalledWith("h1", "u1", RESULT);
    expect(failBuild).not.toHaveBeenCalled();
    const ev = eventsOf();
    expect(ev.map((e) => e.type)).toEqual(["started", "agent", "agent", "done"]);
    expect(ev.at(-1)).toEqual({ type: "done", historyId: "h1", tier: "STANDARD", tokenBalance: 42, qaPending: true, flowPending: true, pagesPending: false, aiProviders: [] });
    expect(JSON.stringify(ev)).not.toContain('"frontend":"F"'); // the project itself is in the history row, not in events
    expect(store.jobs.get(job.id)!.status).toBe("DONE");
  });

  it("hands the pipeline the prompt, tier, build id and a deadline", async () => {
    const pipeline = vi.fn(async () => RESULT);
    await runJob(job, deps({ pipeline, buildMaxMs: 10 * 60_000 }).d);
    const [input] = pipeline.mock.calls[0] as unknown as [{ buildId: string; prompt: string; tier: string; deadline: number }];
    expect(input).toMatchObject({ buildId: "h1", prompt: "a shop", tier: "STANDARD" });
    expect(input.deadline - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(input.deadline - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  });

  it("records which AI providers answered", async () => {
    const generate = async (): Promise<AiResult> => ({ ...(await AI_OK()), provider: "anthropic" });
    const pipeline: RunnerDeps["pipeline"] = async (_in, { callAI }) => {
      await callAI("p", { agent: "frontend" });
      return RESULT;
    };
    await runJob(job, deps({ generate, pipeline }).d);
    expect(eventsOf().at(-1)).toMatchObject({ type: "done", aiProviders: ["anthropic"] });
  });
});

describe("a build that fails", () => {
  it("refunds ONCE, tells the browser, marks the job FAILED and saves nothing", async () => {
    const { d, saveResult, failBuild } = deps({ pipeline: async () => { throw new Error("Agent 2 could not finish the full website: part 3 ..."); } });
    expect(await runJob(job, d)).toBe("FAILED");
    expect(saveResult).not.toHaveBeenCalled();
    expect(failBuild).toHaveBeenCalledTimes(1);
    expect(failBuild).toHaveBeenCalledWith("u1", "h1", "Agent 2 could not finish the full website: part 3 ... Your tokens were returned.");
    expect(eventsOf().at(-1)).toEqual({ type: "error", error: "Agent 2 could not finish the full website: part 3 ... Your tokens were returned." });
    expect(store.jobs.get(job.id)).toMatchObject({ status: "FAILED", error: expect.stringContaining("part 3") });
  });

  it("uses the friendly message when every AI provider is down", async () => {
    const attempts: AiAttempt[] = [{ provider: "gemini", model: "g", ok: false, error: "HTTP 503", ms: 1 }];
    const { d, failBuild } = deps({ pipeline: async () => { throw new AiUnavailableError(attempts); } });
    await runJob(job, d);
    expect(failBuild.mock.calls[0][2]).toMatch(/temporarily unavailable.*Your tokens were returned\.$/);
  });

  it("reports the error for the debug agent", async () => {
    const report = vi.fn();
    await runJob(job, deps({ pipeline: async () => { throw new Error("boom"); }, report }).d);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("a history row that was already closed (and refunded) is not overwritten and not refunded twice", async () => {
    const { d, failBuild } = deps({ saveResult: vi.fn(async () => false) });
    expect(await runJob(job, d)).toBe("FAILED");
    expect(failBuild).not.toHaveBeenCalled();
    expect(eventsOf().at(-1)).toMatchObject({ type: "error", error: expect.stringMatching(/cancelled/) });
  });

  it("a damaged job is failed and refunded instead of crashing the worker", async () => {
    await setup({ nonsense: true });
    const { d, failBuild } = deps();
    expect(await runJob(job, d)).toBe("FAILED");
    expect(failBuild).toHaveBeenCalledTimes(1);
  });
});

describe("events", () => {
  it("keep their order even when the database answers at random speeds", async () => {
    const real = store.addEvent.bind(store);
    store.addEvent = async (jobId, seq, data) => {
      await new Promise((r) => setTimeout(r, Math.random() * 8));
      return real(jobId, seq, data);
    };
    const pipeline: RunnerDeps["pipeline"] = async (_in, { emit }) => {
      for (let i = 0; i < 30; i++) emit({ type: "agent", i });
      return RESULT;
    };
    await runJob(job, deps({ pipeline }).d);
    const ev = eventsOf();
    expect(ev.filter((e) => e.type === "agent").map((e) => e.i)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect((store.events.get(job.id) ?? []).map((e) => e.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: ev.length }, (_, i) => i + 1));
  });
});

describe("heartbeat and lost jobs", () => {
  it("sends heartbeats while the build runs", async () => {
    const before = store.jobs.get(job.id)!.heartbeatAt!.getTime();
    const pipeline: RunnerDeps["pipeline"] = async () => {
      await new Promise((r) => setTimeout(r, 60));
      return RESULT;
    };
    await runJob(job, deps({ pipeline, heartbeatMs: 10 }).d);
    expect(store.jobs.get(job.id)!.heartbeatAt!.getTime()).toBeGreaterThan(before);
  });

  it("when another worker takes the job over, this one stops spending money and saves / refunds NOTHING", async () => {
    let aiCallsAfterLoss = 0;
    const pipeline: RunnerDeps["pipeline"] = async (_in, { callAI }) => {
      await new Promise((r) => setTimeout(r, 60)); // meanwhile the job is reaped and claimed by "w2"
      try {
        await callAI("p", { agent: "frontend" });
        aiCallsAfterLoss++;
      } catch (e) {
        throw e;
      }
      return RESULT;
    };
    const { d, saveResult, failBuild } = deps({ pipeline, heartbeatMs: 10 });
    const running = runJob(job, d);
    await new Promise((r) => setTimeout(r, 20));
    Object.assign(store.jobs.get(job.id)!, { lockedBy: "w2" }); // takeover
    expect(await running).toBe("LOST");
    expect(aiCallsAfterLoss).toBe(0);
    expect(saveResult).not.toHaveBeenCalled();
    expect(failBuild).not.toHaveBeenCalled();
    expect(store.jobs.get(job.id)).toMatchObject({ status: "RUNNING", lockedBy: "w2" }); // the new owner's job is untouched
  });

  it("a pipeline that still FINISHES after the job was taken over writes nothing: no save, no refund, no bogus error event", async () => {
    const pipeline: RunnerDeps["pipeline"] = async () => {
      await new Promise((r) => setTimeout(r, 60)); // never calls the AI again, so only the check after the pipeline can notice
      return RESULT;
    };
    const { d, saveResult, failBuild } = deps({ pipeline, heartbeatMs: 10 });
    const running = runJob(job, d);
    await new Promise((r) => setTimeout(r, 20));
    Object.assign(store.jobs.get(job.id)!, { lockedBy: "w2" }); // takeover
    expect(await running).toBe("LOST");
    expect(saveResult).not.toHaveBeenCalled();
    expect(failBuild).not.toHaveBeenCalled();
    expect(eventsOf().map((e) => e.type)).toEqual(["started"]); // nothing that would confuse the browser following the NEW owner
    expect(store.jobs.get(job.id)).toMatchObject({ status: "RUNNING", lockedBy: "w2" });
  });

  it("a database hiccup during a heartbeat does not count as a lost job", async () => {
    store.heartbeat = async () => { throw new Error("connection reset"); };
    const pipeline: RunnerDeps["pipeline"] = async () => {
      await new Promise((r) => setTimeout(r, 40));
      return RESULT;
    };
    expect(await runJob(job, deps({ pipeline, heartbeatMs: 10 }).d)).toBe("DONE");
  });
});

describe("abandoned jobs (worker died twice)", () => {
  it("refunds and tells the browser", async () => {
    const failBuild = vi.fn<RunnerDeps["failBuild"]>(async () => true);
    await failAbandonedJob(job, { queue, failBuild, log: quiet });
    expect(failBuild).toHaveBeenCalledWith("u1", "h1", expect.stringMatching(/interrupted.*returned/));
    expect(eventsOf().at(-1)).toMatchObject({ type: "error" });
  });
});

describe("payload parsing", () => {
  it("accepts a good payload and rejects junk", () => {
    expect(parsePayload(PAYLOAD)).toEqual(PAYLOAD);
    expect(parsePayload({ prompt: "  ", tier: "FREE" })).toBeNull();
    expect(parsePayload(null)).toBeNull();
    expect(parsePayload({ prompt: "x" })).toBeNull();
  });
});
