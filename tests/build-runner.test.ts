import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError } from "@/lib/ai/types";
import type { AiAttempt, AiResult } from "@/lib/ai/types";
import { UNVERIFIED_NOTICE, failAbandonedJob, parsePayload, runJob, verifyFailureMessage, type RunnerDeps } from "@/lib/build/job-runner";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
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
    // verification is off in this test, so the saved QA text carries the visible NOT VERIFIED notice
    expect(saveResult).toHaveBeenCalledWith("h1", "u1", { ...RESULT, qa: UNVERIFIED_NOTICE + RESULT.qa }, { status: "skipped", checkedAt: expect.any(String) });
    expect(failBuild).not.toHaveBeenCalled();
    const ev = eventsOf();
    expect(ev.map((e) => e.type)).toEqual(["started", "agent", "agent", "verify", "done"]); // "verify" = skipped: verification is off in this test
    expect(ev.at(-1)).toEqual({ type: "done", historyId: "h1", tier: "STANDARD", tokenBalance: 42, qaPending: true, flowPending: true, pagesPending: false, aiProviders: [], verified: { status: "skipped" } });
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

/**
 * Worker "w2" takes the job over; resolves once this runner's own heartbeat has been told so. No fixed waiting time: on a busy PC a whole
 * test can pass without one heartbeat.
 */
const takenOver = () =>
  new Promise<void>((noticed) => {
    const heartbeat = store.heartbeat.bind(store);
    store.heartbeat = async (...args) => {
      const mine = await heartbeat(...args);
      if (!mine) setTimeout(noticed); // after the runner has read the answer
      return mine;
    };
    Object.assign(store.jobs.get(job.id)!, { lockedBy: "w2" });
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
      await takenOver(); // the job is reaped and claimed by "w2"
      try {
        await callAI("p", { agent: "frontend" });
        aiCallsAfterLoss++;
      } catch (e) {
        throw e;
      }
      return RESULT;
    };
    const { d, saveResult, failBuild } = deps({ pipeline, heartbeatMs: 10 });
    expect(await runJob(job, d)).toBe("LOST");
    expect(aiCallsAfterLoss).toBe(0);
    expect(saveResult).not.toHaveBeenCalled();
    expect(failBuild).not.toHaveBeenCalled();
    expect(store.jobs.get(job.id)).toMatchObject({ status: "RUNNING", lockedBy: "w2" }); // the new owner's job is untouched
  });

  it("a pipeline that still FINISHES after the job was taken over writes nothing: no save, no refund, no bogus error event", async () => {
    const pipeline: RunnerDeps["pipeline"] = async () => {
      await takenOver(); // never calls the AI again, so only the check after the pipeline can notice
      return RESULT;
    };
    const { d, saveResult, failBuild } = deps({ pipeline, heartbeatMs: 10 });
    expect(await runJob(job, d)).toBe("LOST");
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
    // jobs queued before Website / App existed have no kind: they are websites (lib/app-mode.ts)
    expect(parsePayload(PAYLOAD)).toEqual({ ...PAYLOAD, kind: "website" });
    expect(parsePayload({ ...PAYLOAD, kind: "app" })).toEqual({ ...PAYLOAD, kind: "app" });
    expect(parsePayload({ ...PAYLOAD, kind: "game" })?.kind).toBe("website");
    expect(parsePayload({ prompt: "  ", tier: "FREE" })).toBeNull();
    expect(parsePayload(null)).toBeNull();
    expect(parsePayload({ prompt: "x" })).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------------------------
// Phase 1c: a paid build is only DONE when the compile-and-run check passed
const PARTS = { frontend: "FIXED-F", backend: "FIXED-B", database: "FIXED-D" };
const outcome = (over: Partial<VerifyOutcome> = {}): VerifyOutcome => ({
  status: "passed", ok: true, parts: PARTS, degraded: false, security: null, journeys: null, browser: null, browserShots: [], errors: [], report: null, message: "The build compiled and ran after 1 repair round(s).",
  rounds: [{ round: 0, ok: false, errors: 1, ms: 1, steps: [], fixed: ["app/page.tsx"] }, { round: 1, ok: true, errors: 0, ms: 1, steps: [], fixed: [] }],
  ...over,
});
const failedOutcome = (status: VerifyOutcome["status"]): VerifyOutcome =>
  outcome({ status, ok: false, message: status === "infrastructure" ? "Cloud Run is down" : "The build still fails after 5 repair rounds.", errors: [{ step: "typecheck", file: "app/page.tsx", line: 1, message: "Type error", fixable: true }], rounds: Array.from({ length: 6 }, (_, i) => ({ round: i, ok: false, errors: 1, ms: 1, steps: [], fixed: [] })) });

describe("verification (Phase 1c)", () => {
  it("a build that passes the check is saved WITH the repaired code, and the done event says so", async () => {
    const verify = vi.fn(async () => outcome());
    const { d, saveResult, failBuild } = deps({ verify });
    expect(await runJob(job, d)).toBe("DONE");
    expect(saveResult.mock.calls[0][2]).toMatchObject({ spec: "S", ...PARTS });
    expect(failBuild).not.toHaveBeenCalled();
    expect(eventsOf().at(-1)).toMatchObject({ type: "done", verified: { status: "passed", repairs: 1, degraded: false } });
    const input = (verify.mock.calls[0] as unknown as [{ spec: string; parts: unknown; buildId: string }])[0];
    expect(input).toMatchObject({ buildId: "h1", spec: "S", parts: { frontend: "F", backend: "B", database: "D" } });
  });

  it("the done event carries the security gate verdict (so a deploy step can refuse a blocked build)", async () => {
    const security = { probes: { passed: 13, failed: 0, skipped: 1, warnings: [] }, audit: { counts: { critical: 0, high: 3, moderate: 2, low: 0 }, blocking: 0, accepted: 3 }, secrets: { blocking: 0, testKeys: 0 }, blocked: false, reasons: [] };
    const { d } = deps({ verify: async () => outcome({ security }) });
    await runJob(job, d);
    expect(eventsOf().at(-1)).toMatchObject({ type: "done", security });
  });

  it("Phase 2b: the verdict is SAVED with the build (journeys, security, repairs), and the done event carries the journey counts", async () => {
    const journeys = { tested: true, passed: 38, failed: 1, skipped: 0, warnings: ["profile-edit"], checks: [{ id: "profile-edit", title: "A user can edit their profile", severity: "medium" as const, status: "fail" as const, route: "/api/profile", evidence: "PATCH answered 400" }] };
    const security = { probes: { passed: 20, failed: 0, skipped: 0, warnings: [] }, audit: null, secrets: { blocking: 0, testKeys: 0 }, blocked: false, reasons: [] };
    const { d, saveResult } = deps({ verify: async () => outcome({ journeys, security }) });
    expect(await runJob(job, d)).toBe("DONE");
    expect(saveResult.mock.calls[0][3]).toMatchObject({ status: "passed", outcome: "passed", repairs: 1, degraded: false, journeys, security, checkedAt: expect.any(String) });
    const done = eventsOf().at(-1)!;
    expect(done).toMatchObject({ type: "done", journeys: { tested: true, passed: 38, failed: 1, skipped: 0, warnings: ["profile-edit"] } });
    expect(JSON.stringify(done)).not.toContain("PATCH answered 400"); // the event stays slim: the full list is in the saved verdict
  });

  it("Phase 2b-2: browser results are saved with every build, screenshots only with a FAILED draft", async () => {
    const browser = { tested: true, enforced: true, passed: 34, failed: 1, skipped: 0, warnings: ["modal-close"], checks: [] };
    const browserShots = [{ id: "modal-close", png: "iVBORw0KGgoAAAA" }];
    const good = deps({ verify: async () => outcome({ browser, browserShots }) });
    expect(await runJob(job, good.d)).toBe("DONE");
    expect(good.saveResult.mock.calls[0][3]).toMatchObject({ status: "passed", browser });
    expect(JSON.stringify(good.saveResult.mock.calls[0])).not.toContain("iVBOR");
    expect(eventsOf().at(-1)).toMatchObject({ type: "done", browser: { tested: true, enforced: true, passed: 34, failed: 1, skipped: 0, warnings: ["modal-close"] } });

    const saveDraft = vi.fn(async () => {});
    const bad = deps({ verify: async () => ({ ...failedOutcome("unfixed"), browser, browserShots }), saveDraft });
    await runJob(job, bad.d);
    expect((saveDraft.mock.calls[0] as unknown[])[2]).toMatchObject({ verification: { status: "failed", browser, browserShots } });
  });

  it("Phase 2b: a failed build's draft keeps the verdict too (which journeys failed), for the report", async () => {
    const journeys = { tested: true, passed: 30, failed: 1, skipped: 0, warnings: [], checks: [{ id: "idor-order", title: "A customer cannot open another customer's order", severity: "critical" as const, status: "fail" as const }] };
    const saveDraft = vi.fn(async () => {});
    const { d } = deps({ verify: async () => ({ ...failedOutcome("unfixed"), journeys }), saveDraft });
    await runJob(job, d);
    expect((saveDraft.mock.calls[0] as unknown[])[2]).toMatchObject({ verification: { status: "failed", outcome: "unfixed", repairs: 5, journeys } });
  });

  it("a build that FAILS the check is never DONE: draft kept, token refunded once, clear message, job FAILED", async () => {
    const saveDraft = vi.fn(async () => {});
    const { d, saveResult, failBuild } = deps({ verify: async () => failedOutcome("unfixed"), saveDraft });
    expect(await runJob(job, d)).toBe("FAILED");
    expect(saveResult).not.toHaveBeenCalled();
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft.mock.calls[0]).toMatchObject(["h1", "u1", { spec: "S", ...PARTS, qa: expect.stringContaining("Build verification FAILED") }]);
    expect(failBuild).toHaveBeenCalledTimes(1);
    const message = failBuild.mock.calls[0][2];
    expect(message).toMatch(/did not pass the automatic compile-and-run check after 5 repair round\(s\)/);
    expect(message).toMatch(/kept as a draft/);
    expect(message).toMatch(/Your tokens were returned/);
    expect(eventsOf().at(-1)).toEqual({ type: "error", error: message });
    expect(store.jobs.get(job.id)).toMatchObject({ status: "FAILED" });
  });

  it("when the verification service itself failed, the user is told that, and still refunded", async () => {
    const { d, failBuild } = deps({ verify: async () => failedOutcome("infrastructure") });
    await runJob(job, d);
    expect(failBuild.mock.calls[0][2]).toMatch(/could not be checked because the verification service had a problem \(Cloud Run is down\).*not delivered.*Your tokens were returned/);
  });

  it("the refund happens even if saving the draft fails", async () => {
    const { d, failBuild } = deps({ verify: async () => failedOutcome("unfixed"), saveDraft: async () => { throw new Error("db down"); } });
    expect(await runJob(job, d)).toBe("FAILED");
    expect(failBuild).toHaveBeenCalledTimes(1);
  });

  it("an unexpected crash inside verification refunds like any other failure", async () => {
    const { d, failBuild, saveResult } = deps({ verify: async () => { throw new Error("verifier exploded"); } });
    expect(await runJob(job, d)).toBe("FAILED");
    expect(failBuild.mock.calls[0][2]).toBe("verifier exploded Your tokens were returned.");
    expect(saveResult).not.toHaveBeenCalled();
  });

  it("with verification OFF a paid build is delivered with a visible NOT VERIFIED notice (never silently)", async () => {
    const { d, saveResult } = deps({ verify: null });
    expect(await runJob(job, d)).toBe("DONE");
    expect(saveResult.mock.calls[0][2].qa.startsWith(UNVERIFIED_NOTICE)).toBe(true);
    expect(saveResult.mock.calls[0][2].qa).toContain("NOT VERIFIED");
    expect(eventsOf().map((e) => e.type === "verify" ? `verify:${e.status}` : e.type)).toContain("verify:skipped");
    expect(eventsOf().at(-1)).toMatchObject({ verified: { status: "skipped" } });
  });

  it("free builds are never verified (they are a compact preview, not a full project)", async () => {
    await setup({ ...PAYLOAD, tier: "FREE" });
    const verify = vi.fn(async () => outcome());
    const { d, saveResult } = deps({ verify });
    expect(await runJob(job, d)).toBe("DONE");
    expect(verify).not.toHaveBeenCalled();
    expect(saveResult.mock.calls[0][2].qa).toBe("Q"); // no notice either
    expect(eventsOf().at(-1)).not.toHaveProperty("verified");
  });

  it("if the job is taken over while it is being verified, nothing is saved, refunded or reported", async () => {
    const verify: NonNullable<RunnerDeps["verify"]> = async () => {
      await takenOver();
      return failedOutcome("unfixed"); // would normally refund
    };
    const { d, saveResult, failBuild } = deps({ verify, saveDraft: vi.fn(async () => {}), heartbeatMs: 10 });
    expect(await runJob(job, d)).toBe("LOST");
    expect(saveResult).not.toHaveBeenCalled();
    expect(failBuild).not.toHaveBeenCalled();
    expect(eventsOf().map((e) => e.type)).not.toContain("error");
  });

  it("the messages", () => {
    const m = (status: VerifyOutcome["status"]) => verifyFailureMessage(failedOutcome(status));
    expect(m("unfixed")).toMatch(/after 5 repair round/);
    expect(m("timeout")).toMatch(/not enough time/);
    expect(m("infrastructure")).toMatch(/verification service/);
    for (const s of ["unfixed", "timeout", "infrastructure"] as const) expect(m(s)).toMatch(/Your tokens were returned/);
  });
});
