import { describe, expect, it, vi } from "vitest";
import { fetchBuildItem, followBuildJob, type JobEvent } from "../app/orchestrate/followBuildJob";

type Poll = { status: string; position?: number | null; events?: JobEvent[]; last?: number; final?: boolean };
const ok = (b: Poll) => new Response(JSON.stringify({ position: null, events: [], last: 0, final: false, ...b }), { status: 200 });
const http = (status: number) => new Response("{}", { status });

/** A fetch that answers with the prepared responses in order and records the URLs. */
function script(...answers: (Response | Error)[]) {
  const urls: string[] = [];
  let i = 0;
  const fetchFn = (async (url: string) => {
    urls.push(url);
    const a = answers[Math.min(i++, answers.length - 1)];
    if (a instanceof Error) throw a;
    return a.clone();
  }) as unknown as typeof fetch;
  return { fetchFn, urls };
}
const fast = { sleep: async () => {}, maxMs: 1e9 };
const ev = (seq: number, o: Record<string, unknown>): JobEvent => ({ seq, type: "agent", ...o });

describe("followBuildJob", () => {
  it("reports every event once, in order, and returns the done event", async () => {
    const s = script(
      ok({ status: "QUEUED", position: 2 }),
      ok({ status: "RUNNING", events: [ev(1, { type: "started" }), ev(2, { agent: "frontend", status: "start" })], last: 2 }),
      ok({ status: "RUNNING", events: [ev(3, { agent: "frontend", status: "done" })], last: 3 }),
      ok({ status: "DONE", events: [ev(4, { type: "done", historyId: "h1", tier: "STANDARD", tokenBalance: 40, qaPending: true })], last: 4, final: true })
    );
    const seen: number[] = [];
    const polls: (number | null)[] = [];
    const r = await followBuildJob("job1", { ...fast, fetchFn: s.fetchFn, onEvent: (e) => seen.push(e.seq), onPoll: (p) => polls.push(p.position) });
    expect(r).toEqual({ kind: "done", done: expect.objectContaining({ historyId: "h1", tier: "STANDARD", tokenBalance: 40, qaPending: true }) });
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(polls[0]).toBe(2); // the place in the queue is reported
    // asks only for what it has not seen yet
    expect(s.urls.map((u) => u.split("after=")[1])).toEqual(["0", "0", "2", "3"]);
    expect(s.urls[0]).toContain("/api/orchestrate/jobs/job1?");
  });

  it("returns the error of a failed build", async () => {
    const s = script(ok({ status: "FAILED", events: [ev(1, { type: "error", error: "Agent 2 could not finish. Your tokens were returned." })], last: 1, final: true }));
    expect(await followBuildJob("j", { ...fast, fetchFn: s.fetchFn })).toEqual({ kind: "error", error: "Agent 2 could not finish. Your tokens were returned." });
  });

  it("a failed job without an error event still ends with an error", async () => {
    const s = script(ok({ status: "FAILED", final: true }));
    expect(await followBuildJob("j", { ...fast, fetchFn: s.fetchFn })).toMatchObject({ kind: "error" });
  });

  it("a finished job without a done event is 'unreachable' (the caller looks at the history)", async () => {
    expect(await followBuildJob("j", { ...fast, fetchFn: script(ok({ status: "DONE", final: true })).fetchFn })).toEqual({ kind: "unreachable" });
  });

  it("survives network failures and server errors in between", async () => {
    const s = script(new Error("offline"), http(502), ok({ status: "RUNNING", events: [ev(1, { agent: "spec", status: "start" })], last: 1 }), new Error("offline"), ok({ status: "DONE", events: [ev(2, { type: "done", historyId: "h9" })], last: 2, final: true }));
    const seen: number[] = [];
    const r = await followBuildJob("j", { ...fast, fetchFn: s.fetchFn, onEvent: (e) => seen.push(e.seq) });
    expect(r).toMatchObject({ kind: "done", done: { historyId: "h9" } });
    expect(seen).toEqual([1, 2]);
  });

  it("gives up after too many failures in a row", async () => {
    const s = script(new Error("offline"));
    expect(await followBuildJob("j", { ...fast, fetchFn: s.fetchFn, maxFailures: 5 })).toEqual({ kind: "unreachable" });
    expect(s.urls).toHaveLength(5);
  });

  it("a successful poll resets the failure count", async () => {
    const answers: (Response | Error)[] = [];
    for (let i = 0; i < 4; i++) answers.push(new Error("x"), new Error("x"), ok({ status: "RUNNING" }));
    answers.push(ok({ status: "DONE", events: [ev(1, { type: "done", historyId: "h" })], last: 1, final: true }));
    expect(await followBuildJob("j", { ...fast, fetchFn: script(...answers).fetchFn, maxFailures: 3 })).toMatchObject({ kind: "done" });
  });

  it("401 = session expired (clear message), 404 = unknown job", async () => {
    expect(await followBuildJob("j", { ...fast, fetchFn: script(http(401)).fetchFn })).toMatchObject({ kind: "error", error: expect.stringMatching(/sign in again/) });
    expect(await followBuildJob("j", { ...fast, fetchFn: script(http(404)).fetchFn })).toEqual({ kind: "unreachable" });
  });

  it("waits longer between polls while queued than while running", async () => {
    const sleeps: number[] = [];
    const s = script(ok({ status: "QUEUED", position: 1 }), ok({ status: "RUNNING" }), ok({ status: "DONE", events: [ev(1, { type: "done", historyId: "h" })], last: 1, final: true }));
    await followBuildJob("j", { fetchFn: s.fetchFn, sleep: async (ms) => void sleeps.push(ms), queuedIntervalMs: 3000, runningIntervalMs: 1500, maxMs: 1e9 });
    expect(sleeps).toEqual([3000, 1500]);
  });

  it("stops after maxMs and when aborted (the build keeps running on the server)", async () => {
    let t = 0;
    const s = script(ok({ status: "RUNNING" }));
    expect(await followBuildJob("j", { fetchFn: s.fetchFn, sleep: async (ms) => void (t += ms), now: () => t, maxMs: 10_000, runningIntervalMs: 4000 })).toEqual({ kind: "unreachable" });
    const ctl = new AbortController();
    ctl.abort();
    expect(await followBuildJob("j", { ...fast, fetchFn: s.fetchFn, signal: ctl.signal })).toEqual({ kind: "unreachable" });
  });

  it("encodes the job id", async () => {
    const s = script(http(404));
    await followBuildJob("a/b?c", { ...fast, fetchFn: s.fetchFn });
    expect(s.urls[0]).toContain("a%2Fb%3Fc");
  });
});

describe("fetchBuildItem", () => {
  it("returns the first history item, or null on any problem", async () => {
    const good = vi.fn(async () => new Response(JSON.stringify({ history: [{ id: "h1", frontend: "F" }] }), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchBuildItem("h1", good)).toEqual({ id: "h1", frontend: "F" });
    expect((good as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe("/api/history?id=h1");
    expect(await fetchBuildItem("h1", (async () => http(500)) as unknown as typeof fetch)).toBeNull();
    expect(await fetchBuildItem("h1", (async () => new Response(JSON.stringify({ history: [] }))) as unknown as typeof fetch)).toBeNull();
    expect(await fetchBuildItem("h1", (async () => { throw new Error("x"); }) as unknown as typeof fetch)).toBeNull();
  });
});
