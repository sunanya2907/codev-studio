import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, type BuildQueue, type JobRow } from "@/lib/build/queue";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import { failAbandonedVersionJob, runVersionJob, VERSION_JOB_KIND, versionFailureMessage, type VersionJobDeps } from "@/lib/build/version-job";
import { recordCustomization } from "@/lib/versions";
import { MemoryQueueStore } from "./memory-queue-store";
import { MemoryVersionStore } from "./memory-version-store";
import { describeCheckEvent, followVersionCheck } from "../app/orchestrate/versionCheck";

const ui = (t: string) => `=== FILE: app/page.tsx ===\nexport default function P() { return <p>${t}</p>; }\n`;
const outcome = (over: Partial<VerifyOutcome> = {}): VerifyOutcome => ({
  status: "passed",
  ok: true,
  parts: { frontend: ui("two, repaired"), backend: "B", database: "D" },
  rounds: [
    { round: 0, ok: false, errors: 1, ms: 1, steps: [], fixed: ["app/page.tsx"] },
    { round: 1, ok: true, errors: 0, ms: 1, steps: [], fixed: [] },
  ],
  errors: [],
  report: null,
  degraded: false,
  security: null,
  journeys: null,
  browser: null,
  browserShots: [],
  message: "passed after 1 repair round",
  ...over,
});

let qstore: MemoryQueueStore;
let queue: BuildQueue;
let vstore: MemoryVersionStore;
let refund: ReturnType<typeof vi.fn>;

async function queuedCheck(): Promise<{ job: JobRow; versionId: string }> {
  const r = await recordCustomization(vstore, { historyId: "h1", userId: "u1", agent: "frontend", instruction: "bigger title", code: ui("two"), check: true });
  await queue.enqueue({ userId: "u1", historyId: r.version.id, kind: VERSION_JOB_KIND, payload: { versionId: r.version.id } });
  const job = (await queue.claimNext("w1"))!;
  return { job, versionId: r.version.id };
}
const deps = (over: Partial<VersionJobDeps> = {}): VersionJobDeps => ({
  queue,
  workerId: "w1",
  generate: vi.fn(),
  verify: vi.fn(async () => outcome()),
  store: vstore,
  refund: refund as unknown as VersionJobDeps["refund"],
  heartbeatMs: 1_000_000,
  log: { log: () => {}, error: () => {} },
  ...over,
});
const events = async (jobId: string) => (await queue.poll("u1", jobId, 0))!.events;

beforeEach(() => {
  qstore = new MemoryQueueStore(() => new Date());
  queue = createQueue(qstore, { staleMs: 90_000 });
  vstore = new MemoryVersionStore();
  vstore.addHistory("h1", "u1", { frontend: ui("one"), backend: "B", database: "D" });
  refund = vi.fn(async () => {});
});

describe("checking a customization before it is saved", () => {
  it("passes: the REPAIRED code is saved, the version is SAVED and verified, the job is DONE, no refund", async () => {
    const { job, versionId } = await queuedCheck();
    const verify = vi.fn(async () => outcome());
    expect(await runVersionJob(job, deps({ verify }))).toBe("SAVED");
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ buildId: "h1", spec: "SPEC v1", parts: { frontend: ui("two"), backend: "B", database: "D" } }));
    expect(vstore.histories.get("h1")!.frontend).toBe(ui("two, repaired"));
    const v = (await vstore.getById(versionId))!;
    expect(v.status).toBe("SAVED");
    expect(JSON.parse(v.verification!)).toMatchObject({ status: "passed", repairs: 1 });
    expect(refund).not.toHaveBeenCalled();
    expect((await qstore.getJob(job.id))!.status).toBe("DONE");
    const done = (await events(job.id)).at(-1)!;
    expect(done).toMatchObject({ type: "done", historyId: "h1", number: 2, repairs: 1, verified: true });
  });

  it("fails: the saved build stays exactly as it was, the version is FAILED with a plain reason, the token is returned ONCE", async () => {
    const { job, versionId } = await queuedCheck();
    const bad = outcome({ status: "unfixed", ok: false, errors: [{ step: "typecheck", file: "app/page.tsx", line: 3, message: "Cannot find name 'x'.", fixable: true }] });
    expect(await runVersionJob(job, deps({ verify: async () => bad }))).toBe("FAILED");
    expect(vstore.histories.get("h1")!.frontend).toBe(ui("one"));
    const v = (await vstore.getById(versionId))!;
    expect(v.status).toBe("FAILED");
    expect(v.error).toMatch(/did not pass the check.*not saved.*token was returned.*app\/page\.tsx: Cannot find name 'x'\./);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith("u1");
    expect((await qstore.getJob(job.id))!.status).toBe("FAILED");
    expect((await events(job.id)).at(-1)).toMatchObject({ type: "error" });
    // a late "abandoned" for the same job does not refund again
    await failAbandonedVersionJob(job, deps());
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("the checking service failing is explained as such (not blamed on the change), and refunded", async () => {
    const { job } = await queuedCheck();
    await runVersionJob(job, deps({ verify: async () => outcome({ status: "infrastructure", ok: false, message: "Cloud Run is down" }) }));
    expect((await vstore.list("h1", "u1"))[0].error).toMatch(/checking service had a problem \(Cloud Run is down\)/);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("checking turned off on the worker: not saved, refunded (never saved unchecked)", async () => {
    const { job } = await queuedCheck();
    expect(await runVersionJob(job, deps({ verify: null }))).toBe("FAILED");
    expect(vstore.histories.get("h1")!.frontend).toBe(ui("one"));
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("a crash during the check: not saved, refunded, the job is closed", async () => {
    const { job } = await queuedCheck();
    expect(await runVersionJob(job, deps({ verify: async () => { throw new Error("boom"); } }))).toBe("FAILED");
    expect(vstore.histories.get("h1")!.frontend).toBe(ui("one"));
    expect(refund).toHaveBeenCalledTimes(1);
    expect((await qstore.getJob(job.id))!.status).toBe("FAILED");
  });

  it("a worker that died twice: the version is rejected and refunded once; a version that already finished is left alone", async () => {
    const { job, versionId } = await queuedCheck();
    await failAbandonedVersionJob(job, deps());
    await failAbandonedVersionJob(job, deps());
    expect((await vstore.getById(versionId))!.status).toBe("FAILED");
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("a job for a version that is not waiting (or belongs to someone else) changes nothing and refunds nothing", async () => {
    const { job, versionId } = await queuedCheck();
    await vstore.updateIf(versionId, "CHECKING", { status: "FAILED" });
    expect(await runVersionJob(job, deps())).toBe("FAILED");
    expect(refund).not.toHaveBeenCalled();
    expect(vstore.histories.get("h1")!.frontend).toBe(ui("one"));
  });

  it("versionFailureMessage names the first problem", () => {
    expect(versionFailureMessage({ status: "unfixed", message: "m", errors: [{ step: "build", message: "Module not found", fixable: true }] })).toMatch(/First problem: Module not found/);
    expect(versionFailureMessage({ status: "timeout", message: "out of time", errors: [] })).toMatch(/checking service had a problem \(out of time\)/);
  });
});

describe("the browser follows the check and then shows what is saved", () => {
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  it("passed: progress lines, then the saved (repaired) build is loaded", async () => {
    const polls = [
      { status: "RUNNING", events: [{ seq: 1, type: "started" }, { seq: 2, type: "verify", status: "start", round: 1 }, { seq: 3, type: "verify", status: "fixing", round: 1, errors: 2 }], last: 3 },
      { status: "DONE", events: [{ seq: 4, type: "done", historyId: "h1", repairs: 1 }], last: 4, final: true },
    ];
    const fetchFn = vi.fn(async (url: string) => (String(url).startsWith("/api/history?id=h1") ? reply({ history: [{ id: "h1", frontend: "SAVED UI" }] }) : reply(polls.shift())));
    const lines: string[] = [];
    const r = await followVersionCheck("job1", "h1", { fetchFn: fetchFn as unknown as typeof fetch, sleep: async () => {}, onProgress: (l) => lines.push(l) });
    expect(r).toMatchObject({ kind: "saved", repairs: 1, item: { frontend: "SAVED UI" } });
    expect(lines).toEqual([
      "Checking your change: installing and building your site with the change.",
      "Checking your change: building and testing it.",
      "The check found 2 problem(s). Repairing them automatically (round 1).",
    ]);
  });

  it("failed: the error message, and the (unchanged) saved build is loaded so the editor shows it again", async () => {
    const fetchFn = vi.fn(async (url: string) =>
      String(url).startsWith("/api/history?id=") ? reply({ history: [{ id: "h1", frontend: "OLD UI" }] }) : reply({ status: "FAILED", events: [{ seq: 1, type: "error", error: "did not pass" }], last: 1, final: true }),
    );
    const r = await followVersionCheck("job1", "h1", { fetchFn: fetchFn as unknown as typeof fetch, sleep: async () => {} });
    expect(r).toMatchObject({ kind: "failed", error: "did not pass", item: { frontend: "OLD UI" } });
  });

  it("describeCheckEvent ignores events it has nothing to say about", () => {
    expect(describeCheckEvent({ seq: 1, type: "verify", status: "step" })).toBeNull();
    expect(describeCheckEvent({ seq: 1, type: "verify", status: "start", round: 3 })).toBe("Check round 3: testing the repaired version.");
  });
});
