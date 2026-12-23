// The build progress panel (components/BuildProgress.tsx, lib/build-progress.ts) and the events behind it. Every stage of a
// build is visible while it runs (agents, every check step, repair rounds, the follow-ups the browser starts), the bar never
// stands still and reaches 100% only at the very end, a page opened later rebuilds the same panel from the stored events, and
// the worker prints one STAGE line per stage.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import BuildProgress from "@/components/BuildProgress";
import { NOT_ANSWERING_MS, STALL_MS, applyProgress, newProgress, progressView, type BuildProgressState, type ProgressEvent } from "@/lib/build-progress";
import { CHECK_GROUPS, checkGroupOf } from "@/lib/build/check-steps";
import { stageLogger } from "@/lib/build/stage-log";
import { runJob, type RunnerDeps } from "@/lib/build/job-runner";
import { verifyAndRepair } from "@/lib/build/verify-loop";
import { createQueue } from "@/lib/build/queue";
import type { PipelineResult } from "@/lib/build/pipeline";
import type { AiAttempt, AiResult } from "@/lib/ai/types";
import type { RunnerReport, Sandbox, VerifyInput } from "@/lib/build/verify-types";
import { followBuildJob } from "@/app/orchestrate/followBuildJob";
import { sampleProject } from "../scripts/sample-project";
import { progressReporter } from "../sandbox/runner.mjs";
import { MemoryQueueStore } from "./memory-queue-store";

// Local time on purpose: the activity list shows the user's own clock (HH:MM).
const T0 = new Date(2026, 11, 22, 19, 40, 0).getTime();
const sec = (s: number) => T0 + s * 1000;
type Timed = { at: number; ev: ProgressEvent };

// The runner's steps (sandbox/runner.mjs) in their order, with how long each takes in the scripted build.
const STEPS: [string, number][] = [["install", 60], ["audit", 5], ["prisma-validate", 3], ["prisma-generate", 8], ["db-push", 10], ["seed", 4], ["typecheck", 30], ["build", 120], ["smoke", 20], ["journeys", 40], ["browser", 50], ["security", 15]];

/**
 * A paid build exactly as the worker writes its events: the four agents, check round 1 fails (25 problems at the type check),
 * the Fixer repairs, check round 2 still fails (3 problems at the compile), one more repair, check round 3 passes, saved.
 */
function paidBuild(): Timed[] {
  const out: Timed[] = [];
  let seq = 0;
  let now = 0;
  const at = (s: number) => (now = s);
  const ev = (body: Record<string, unknown>) => out.push({ at: sec(now), ev: { seq: ++seq, ...body } as ProgressEvent });
  const round = (r: number, failAt: string | null, problems: number) => {
    ev({ type: "verify", status: "start", round: r, ...(r > 0 ? { fixed: ["app/page.tsx", "app/cart/page.tsx"], changed: 2 } : {}) });
    const summary: { name: string; status: string; ms: number }[] = [];
    let stopped = false;
    for (const [name, secs] of STEPS) {
      if (stopped) {
        ev({ type: "check", round: r, step: name, status: "skipped" });
        summary.push({ name, status: "skipped", ms: 0 });
        continue;
      }
      ev({ type: "check", round: r, step: name, status: "working" });
      now += secs;
      const status = name === failAt ? "failed" : "ok";
      ev({ type: "check", round: r, step: name, status, ms: secs * 1000 });
      summary.push({ name, status, ms: secs * 1000 });
      stopped = status === "failed";
    }
    ev({ type: "verify", status: failAt ? "failed" : "passed", round: r, errors: failAt ? problems : 0, steps: summary });
    if (failAt) ev({ type: "verify", status: "fixing", round: r, errors: problems });
  };
  at(1);
  ev({ type: "started", attempt: 1, limitMs: 40 * 60_000 });
  at(2);
  ev({ type: "agent", agent: "spec", status: "start" });
  at(40);
  for (const agent of ["frontend", "backend", "database"]) ev({ type: "agent", agent, status: "start" });
  at(70);
  ev({ type: "agent", agent: "database", status: "done" });
  at(120);
  ev({ type: "agent", agent: "backend", status: "done" });
  at(150);
  ev({ type: "agent", agent: "spec", status: "done" });
  at(260);
  ev({ type: "agent", agent: "frontend", status: "done", files: 40 });
  at(300);
  round(0, "typecheck", 25); // ends at 420 s
  at(540);
  round(1, "build", 3); // ends at 780 s
  at(900);
  round(2, null, 0); // ends at 1265 s
  at(1275);
  ev({ type: "done", historyId: "h1", tier: "STANDARD", tokenBalance: 5, qaPending: true, flowPending: true, pagesPending: true, verified: { status: "passed", repairs: 2 } });
  return out;
}

/** What the browser itself does after the build is saved (its own requests, so these events have no number). */
const followUps = (): Timed[] =>
  (
    [
      [1277, "pages", "start"],
      [1325, "pages", "done"],
      [1326, "qa", "start"],
      [1326, "flow", "start"],
      [1365, "qa", "done"],
      [1385, "flow", "done"],
    ] as const
  ).map(([s, step, status]) => ({ at: sec(s), ev: { type: "followup", step, status } }));

const everything = () => [...paidBuild(), ...followUps()].sort((a, b) => a.at - b.at);
const END = sec(1385);
const stateAt = (events: Timed[], t: number, start: BuildProgressState = newProgress(T0)) => events.filter((e) => e.at <= t).reduce((s, e) => applyProgress(s, e.ev, e.at), start);
const viewAt = (t: number, events = everything()) => progressView(stateAt(events, t), t, { free: false });
const row = (t: number, key: string) => viewAt(t).rows.find((r) => r.key === key);

describe("the stages of a paid build", () => {
  it("lists the stages in order; repairs and the missing pages appear only when they are needed", () => {
    expect(viewAt(sec(100)).rows.map((r) => r.name)).toEqual(["Agent 1 · SRS", "Agent 4 · Database", "Agent 3 · Backend", "Agent 2 · Frontend", "Checking your site", "QA & security report", "Pseudocode & flowchart"]);
    expect(viewAt(sec(1300)).rows.map((r) => r.key)).toEqual(["spec", "database", "backend", "frontend", "check", "repair", "pages", "qa", "flow"]);
  });

  it("shows each agent waiting, working with its seconds, then done", () => {
    expect(row(sec(1), "spec")).toMatchObject({ status: "waiting" });
    expect(row(sec(30), "spec")).toMatchObject({ status: "working", seconds: 28 });
    expect(row(sec(30), "frontend")).toMatchObject({ status: "waiting" });
    expect(row(sec(100), "database")).toMatchObject({ status: "done", seconds: 30 });
    expect(row(sec(270), "frontend")).toMatchObject({ status: "done", detail: "Finished · 40 files" });
  });

  it("says what is happening right now, in plain words, at every point of the build", () => {
    const at = (s: number) => viewAt(sec(s)).now;
    expect(at(0)).toBe("Getting started...");
    expect(at(20)).toBe("Agent 1 is writing the requirements (SRS)...");
    expect(at(50)).toBe("Agents 1, 2, 3 and 4 are working at the same time: requirements, pages, backend and database...");
    expect(at(280)).toBe("Putting the parts together and fixing small problems before the check...");
    expect(at(310)).toBe("Installing packages, the first build on a new machine can take several minutes...");
    expect(at(400)).toBe("Checking the code for type errors...");
    expect(at(430)).toBe("Agent 5 is fixing 25 problems (round 1)...");
    expect(at(700)).toBe("Check round 2: Compiling your site...");
    expect(at(800)).toBe("Agent 5 is fixing 3 problems (round 2)...");
    expect(at(1250)).toBe("Check round 3: Testing your site against common attacks...");
    expect(at(1270)).toBe("All checks passed. Saving your site...");
    expect(at(1276)).toBe("Your site is saved. Preparing the final reports...");
    expect(at(1300)).toBe("Adding the remaining pages of your website...");
    expect(at(1340)).toBe("Writing the QA & security report and drawing the flowcharts...");
    expect(at(1370)).toBe("Drawing the flowcharts and writing the pseudocode...");
    expect(at(1390)).toBe("All checks passed. Your site is ready.");
  });

  it("never says 'Getting started...' once a stage has begun", () => {
    const events = everything();
    for (let t = sec(2); t <= END + 5000; t += 1000) expect(progressView(stateAt(events, t), t, { free: false }).now, `at ${(t - T0) / 1000}s`).not.toMatch(/Getting started/);
  });

  it("the bar keeps moving through the agents, every check round and the repairs, and reaches 100% only when everything is finished", () => {
    const events = everything();
    let prev = -1;
    let prevPercent = -1;
    for (let t = T0; t <= END + 10_000; t += 2000) {
      const v = progressView(stateAt(events, t), t, { free: false });
      const when = `at ${(t - T0) / 1000}s`;
      expect(v.fraction, when).toBeGreaterThanOrEqual(prev);
      if (t > sec(2) && t < END) expect(v.fraction, `the bar stands still ${when}`).toBeGreaterThan(prev);
      expect(v.percent, when).toBeGreaterThanOrEqual(prevPercent);
      if (t < END) expect(v.percent, when).toBeLessThan(100);
      prev = v.fraction;
      prevPercent = v.percent;
    }
    expect(viewAt(END)).toMatchObject({ percent: 100, finished: true, title: "Your website is ready" }); // an App build says "Your app is ready" (tests/agents-ask.test.ts)
  });

  it("shows the check's steps with their own status and time, and the round that runs", () => {
    const sub = (s: number) => Object.fromEntries(row(sec(s), "check")!.sub!.map((x) => [x.key, x.status]));
    expect(row(sec(310), "check")).toMatchObject({ status: "working", detail: "Installing packages" });
    expect(sub(310)).toMatchObject({ install: "working", database: "waiting", typecheck: "waiting", compile: "waiting", start: "waiting", journeys: "waiting", browser: "waiting", security: "waiting" });
    expect(row(sec(362), "check")!.sub!.find((x) => x.key === "install")).toMatchObject({ status: "working", seconds: 62 }); // install is done (360 s), the audit (same group) still runs (360-365 s)
    expect(sub(400)).toMatchObject({ install: "done", database: "done", typecheck: "working", compile: "waiting" });
    // round 1 is over: what failed, and what never ran
    expect(sub(430)).toMatchObject({ install: "done", database: "done", typecheck: "failed", compile: "skipped", security: "skipped" });
    expect(row(sec(430), "check")).toMatchObject({ status: "working", detail: "Round 1 found 25 problems; it runs again after the repair" });
    expect(row(sec(700), "check")).toMatchObject({ status: "working", detail: "Round 2 · Compiling" });
    expect(row(sec(1270), "check")).toMatchObject({ status: "done", detail: "All checks passed after 2 repair rounds" });
    expect(row(sec(1270), "check")!.sub!.every((x) => x.status === "done")).toBe(true);
  });

  it("shows the repair rounds: how many problems, the round, and the files the Fixer changed", () => {
    expect(row(sec(430), "repair")).toMatchObject({ status: "working", detail: "Fixing 25 problems (round 1)" });
    expect(row(sec(600), "repair")).toMatchObject({ status: "working", detail: "Checking the repaired code (round 1)" });
    expect(row(sec(1270), "repair")).toMatchObject({ status: "done", detail: "2 repair rounds, 4 files changed" });
  });

  it("keeps a short activity list with the time of each event, newest first", () => {
    const v = viewAt(sec(430));
    expect(v.activity.map((a) => a.text)).toEqual([
      "Repair round 1: fixing 25 problems",
      "Check round 1: 25 problems",
      "Type check failed (30s)",
      "Database done (25s)",
      "Installing packages done (1m 05s)",
      "Check started",
      "Agent 2 finished (40 files)",
      "Agent 1 finished",
    ]);
    expect(v.activity[0].time).toBe("19:47");
    expect(v.activity.every((a) => /^\d\d:\d\d$/.test(a.time))).toBe(true);
    expect(viewAt(sec(610)).activity.slice(0, 3).map((a) => a.text)).toEqual(["Installing packages done (1m 05s)", "Check round 2 started", "Fixer changed 2 files"]);
  });

  it("shows the elapsed time, the build's time limit and when the last news came", () => {
    const v = viewAt(sec(330));
    expect(v).toMatchObject({ elapsed: "5:30", limit: "max 40 min", lastUpdate: "Last update 30s ago" });
  });
});

describe("every event the worker writes becomes something visible", () => {
  // the agents are done and check round 1 has started
  const checking = () => stateAt(paidBuild(), sec(300));

  it("every runner step shows as working under 'Checking your site', with its own words in the 'now' line", () => {
    let s = checking();
    let seq = 1000;
    const groups = CHECK_GROUPS.map((g) => g.key);
    for (const g of CHECK_GROUPS)
      for (const step of g.steps) {
        const t = sec(310 + seq - 1000);
        s = applyProgress(s, { seq: ++seq, type: "check", round: 0, step, status: "working" }, t);
        const v = progressView(s, t + 1000, { free: false });
        const check = v.rows.find((r) => r.key === "check")!;
        expect(check.status, step).toBe("working");
        expect(check.sub!.find((x) => x.key === g.key), step).toMatchObject({ status: "working" });
        expect(v.now, step).toBe(`${g.working}...`);
        s = applyProgress(s, { seq: ++seq, type: "check", round: 0, step, status: "ok", ms: 1000 }, t + 2000);
      }
    expect(groups).toEqual(["secrets", "accessibility", "phone", "install", "database", "typecheck", "compile", "start", "journeys", "browser", "security"]);
    expect(checkGroupOf("something-new")).toMatchObject({ key: "other" });
    const v = progressView(applyProgress(s, { seq: ++seq, type: "check", round: 0, step: "runner", status: "failed", ms: 5 }, sec(400)), sec(401), { free: false });
    expect(v.rows.find((r) => r.key === "check")!.sub!.find((x) => x.key === "other")).toMatchObject({ status: "failed", label: "Other checks" });
  });

  it("every verify status shows as a stage and a 'now' line", () => {
    const base = checking();
    const at = (s: BuildProgressState, ev: Record<string, unknown>, t: number) => applyProgress(s, ev as ProgressEvent, t);
    const failed = at(base, { seq: 900, type: "verify", status: "failed", round: 0, errors: 1, steps: [{ name: "typecheck", status: "failed", ms: 3000 }] }, sec(330));
    expect(progressView(failed, sec(331), { free: false }).now).toBe("Check round 1 found 1 problem. Preparing the repairs...");
    const fixing = at(failed, { seq: 901, type: "verify", status: "fixing", round: 0, errors: 1 }, sec(331));
    expect(progressView(fixing, sec(340), { free: false })).toMatchObject({ now: "Agent 5 is fixing 1 problem (round 1)..." });
    expect(progressView(fixing, sec(340), { free: false }).rows.find((r) => r.key === "repair")).toMatchObject({ status: "working", seconds: 9 });
    const again = at(fixing, { seq: 902, type: "verify", status: "start", round: 1, fixed: ["app/page.tsx"], changed: 1 }, sec(400));
    expect(progressView(again, sec(401), { free: false }).now).toBe("Check round 2: checking the repaired site...");
    const passed = at(again, { seq: 903, type: "verify", status: "passed", round: 1, errors: 0, steps: STEPS.map(([name, s]) => ({ name, status: "ok", ms: s * 1000 })) }, sec(700));
    const pv = progressView(passed, sec(701), { free: false });
    expect(pv.now).toBe("All checks passed. Saving your site...");
    expect(pv.rows.find((r) => r.key === "check")).toMatchObject({ status: "done", detail: "All checks passed after 1 repair round" });
    expect(pv.rows.find((r) => r.key === "check")!.sub!.find((x) => x.key === "compile")).toMatchObject({ status: "done", seconds: 120 }); // steps the sandbox did not report live come from the round's summary
    expect(pv.activity[0].text).toBe("Check round 2 passed: all checks passed");
    // verification switched off on this server
    const off = at(stateAt(paidBuild(), sec(299)), { seq: 900, type: "verify", status: "skipped" }, sec(300));
    expect(progressView(off, sec(301), { free: false }).rows.find((r) => r.key === "check")).toMatchObject({ status: "skipped", detail: "Switched off on this server" });
    expect(progressView(off, sec(301), { free: false }).now).toBe("Saving your site...");
  });

  it("a build that fails stops the bar and says why, and that the tokens were returned", () => {
    const s = applyProgress(stateAt(paidBuild(), sec(800)), { seq: 9999, type: "error", error: "The website was written, but it still did not pass the automatic compile-and-run check after 2 repair round(s), so it was not delivered as finished. Your tokens were returned, and the unfinished code is kept as a draft in your history." }, sec(805));
    const v = progressView(s, sec(900), { free: false });
    expect(v).toMatchObject({ failed: true, finished: false, title: "The build stopped", notice: null });
    expect(v.now).toMatch(/^The website was written, but it still did not pass .* Your tokens were returned/);
    expect(v.rows.find((r) => r.key === "repair")).toMatchObject({ status: "failed" });
    expect(v.percent).toBeLessThan(100);
    expect(progressView(s, sec(2000), { free: false }).fraction).toBe(v.fraction); // the bar stopped with the build
    expect(v.elapsed).toBe("13:25");
    // a message without it gets it added
    const bare = applyProgress(newProgress(T0), { seq: 1, type: "error", error: "Agent 2 could not finish the full website." }, sec(60));
    expect(progressView(bare, sec(61), { free: false }).now).toBe("Agent 2 could not finish the full website. Your tokens were returned.");
  });

  it("a free build shows Agent 1 and Agent 2 only and ends at 100% when it is saved", () => {
    const f = (s: number, ev: Record<string, unknown>) => ({ at: sec(s), ev: ev as ProgressEvent });
    const events = [
      f(1, { seq: 1, type: "started", attempt: 1 }),
      f(2, { seq: 2, type: "agent", agent: "spec", status: "start" }),
      f(20, { seq: 3, type: "agent", agent: "spec", status: "done" }),
      f(20, { seq: 4, type: "agent", agent: "frontend", status: "start" }),
      f(80, { seq: 5, type: "agent", agent: "frontend", status: "done" }),
      f(82, { seq: 6, type: "done", historyId: "h1", tier: "FREE", qaPending: false, flowPending: false, pagesPending: false }),
    ];
    const v = (t: number) => progressView(stateAt(events, t), t, { free: true });
    expect(v(sec(30)).rows.map((r) => r.name)).toEqual(["Agent 1 · SRS", "Agent 2 · Frontend"]);
    expect(v(sec(30)).now).toBe("Agent 2 is building the pages...");
    expect(v(sec(81)).now).toBe("Saving your site...");
    expect(v(sec(81)).percent).toBeLessThan(100);
    expect(v(sec(83))).toMatchObject({ percent: 100, finished: true, now: "Your site is ready." });
  });

  it("a build waiting in the queue says its place, and a restarted build starts its stages again", () => {
    const queued = applyProgress(newProgress(T0), { type: "poll", status: "QUEUED", position: 3, beatAgoMs: null }, sec(5));
    expect(progressView(queued, sec(80), { free: false })).toMatchObject({ now: "Waiting for a free build server: you are number 3 in the queue.", notice: null });
    const restarted = applyProgress(stateAt(paidBuild(), sec(100)), { seq: 500, type: "started", attempt: 2, limitMs: 40 * 60_000 }, sec(400));
    const v = progressView(restarted, sec(401), { free: false });
    expect(v.rows.find((r) => r.key === "spec")).toMatchObject({ status: "waiting" });
    expect(v.activity[0].text).toBe("The build restarted on another server (attempt 2)");
  });

  it("reads the same events twice without counting them twice (a reconnect reads them again)", () => {
    const events = paidBuild().filter((e) => e.at <= sec(430));
    const once = stateAt(events, sec(430));
    const twice = events.reduce((s, e) => applyProgress(s, e.ev, e.at), once);
    expect(progressView(twice, sec(431), { free: false })).toEqual(progressView(once, sec(431), { free: false }));
  });
});

describe("when nothing new arrives", () => {
  const compiling = () => stateAt(paidBuild(), sec(700)); // check round 2 compiles (since 660 s)

  it("after 60 seconds without news it says it is still working, after 3 minutes without a heartbeat that the server is not answering", () => {
    const s = compiling();
    expect(progressView(s, sec(660) + STALL_MS - 1000, { free: false }).notice).toBeNull();
    expect(progressView(s, sec(660) + STALL_MS + 1000, { free: false }).notice).toBe("Still working on compiling, this step can take a while.");
    const polled = applyProgress(s, { type: "poll", status: "RUNNING", position: null, beatAgoMs: 170_000 }, sec(720));
    expect(progressView(polled, sec(725), { free: false }).notice).toBe("Still working on compiling, this step can take a while.");
    expect(progressView(polled, sec(720) + NOT_ANSWERING_MS - 170_000 + 1000, { free: false }).notice).toBe("The build server is not answering. It will retry automatically, or your tokens are returned.");
    // a fresh heartbeat clears it
    const alive = applyProgress(polled, { type: "poll", status: "RUNNING", position: null, beatAgoMs: 4000 }, sec(740));
    expect(progressView(alive, sec(741), { free: false }).notice).toBe("Still working on compiling, this step can take a while.");
  });

  it("the panel says it too, with the clock running (fake timers)", () => {
    vi.useFakeTimers();
    const s = applyProgress(compiling(), { type: "poll", status: "RUNNING", position: null, beatAgoMs: 1000 }, sec(700));
    const html = () => renderToStaticMarkup(createElement(BuildProgress, { free: false, progress: s }));
    vi.setSystemTime(sec(710));
    expect(html()).not.toContain("Still working on");
    expect(html()).toContain("Check round 2: Compiling your site...");
    expect(html()).toContain("Last update 50s ago");
    vi.setSystemTime(sec(730));
    expect(html()).toContain("Still working on compiling, this step can take a while.");
    vi.setSystemTime(sec(700) + NOT_ANSWERING_MS);
    expect(html()).toContain("The build server is not answering. It will retry automatically, or your tokens are returned.");
    expect(html()).toContain("max 40 min");
  });

  afterEach(() => vi.useRealTimers());
});

describe("the panel", () => {
  afterEach(() => vi.useRealTimers());
  const render = (s: BuildProgressState, t: number) => {
    vi.useFakeTimers();
    vi.setSystemTime(t);
    return renderToStaticMarkup(createElement(BuildProgress, { free: false, progress: s }));
  };
  const live = (html: string) => [...html.matchAll(/aria-live="polite"[^>]*>([^<]*)</g)].map((m) => m[1]);

  it("announces only stage changes to screen readers, not every second", () => {
    const s = stateAt(paidBuild(), sec(700));
    const a = render(s, sec(701));
    const b = render(s, sec(709));
    expect(live(a)).toHaveLength(1);
    expect(a).toMatch(/role="status" aria-live="polite"/);
    expect(live(a)).toEqual(live(b));
    expect(live(a)[0]).not.toMatch(/\d+s|%/);
    expect(live(render(stateAt(paidBuild(), sec(800)), sec(801)))).not.toEqual(live(a)); // a new stage is announced
  });

  it("shows the stages, the check's steps, the activity list and the bar", () => {
    const html = render(stateAt(paidBuild(), sec(700)), sec(705));
    for (const text of ["Agent 1 · SRS", "Checking your site", "Repairs", "Compiling", "Installing packages", "Fixer changed 2 files", "Check round 2 started", "max 40 min"]) expect(html).toContain(text);
    expect(html).toMatch(/style="width:\d+%"/);
  });

  it("uses the theme's colours only", () => {
    const src = readFileSync("components/BuildProgress.tsx", "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
    expect(src).not.toMatch(/\b(bg|text|border|from|to)-(blue|green|gray|zinc|neutral|indigo|violet|purple|sky|cyan|teal)-\d/);
  });
});

describe("a page opened in the middle of a build", () => {
  it("rebuilds the same panel from the stored events, with the real times", async () => {
    let clock = T0;
    const store = new MemoryQueueStore(() => new Date(clock));
    const q = createQueue(store, { now: () => new Date(clock) });
    const job = await q.enqueue({ userId: "u1", historyId: "h1", payload: { prompt: "a bakery", tier: "STANDARD" } });
    await q.claimNext("w1");
    const emit = await q.emitter(job.id);
    let live = newProgress(T0);
    let after = 0;
    for (const e of paidBuild().filter((x) => x.at <= sec(700))) {
      clock = e.at;
      const { seq: _seq, ...body } = e.ev;
      void _seq;
      await emit(body);
      const p = (await q.poll("u1", job.id, after))!; // the open page reads it right away
      for (const x of p.events) live = applyProgress(live, x as ProgressEvent, clock);
      after = p.last;
    }
    clock = sec(720);
    const p = (await q.poll("u1", job.id, 0))!; // another device opens the editor now: every stored event at once
    expect(p.events[0]).toMatchObject({ type: "started", ago: 719_000 });
    const reopened = p.events.reduce((s, x) => applyProgress(s, x as ProgressEvent, clock), newProgress(T0));
    expect(progressView(reopened, clock, { free: false })).toEqual(progressView(live, clock, { free: false }));
    expect(progressView(reopened, clock, { free: false }).rows.find((r) => r.key === "check")).toMatchObject({ status: "working", detail: "Round 2 · Compiling" });
  });

  it("the poll tells the browser when the worker last sent its heartbeat", async () => {
    const polls: unknown[] = [];
    const body = { status: "RUNNING", position: null, beatAgoMs: 12_000, events: [{ seq: 1, type: "done", historyId: "h1" }], last: 1, final: true };
    await followBuildJob("job1", { fetchFn: (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch, sleep: async () => {}, onPoll: (x) => polls.push(x) });
    expect(polls).toEqual([{ status: "RUNNING", position: null, beatAgoMs: 12_000 }]);
  });

  it("the editor feeds the panel from the build's events, its own follow-up requests and the stored events of a reopened build", () => {
    const src = readFileSync("app/orchestrate/EditorClient.tsx", "utf8");
    for (const step of ["pages", "qa", "flow"]) expect(src).toContain(`step: "${step}"`);
    expect(src).toContain('onPoll: (p) => track({ type: "poll", ...p })');
    expect(src).toContain("watchRunningBuild(new Date(running.createdAt).getTime(), running.jobId)");
    expect(src).toContain('<BuildProgress inline free={tier === "FREE"} app={buildKind === "app"} progress={progress} onAnswer={answerBuildQuestion} />');
  });
});

// ---------------------------------------------------------------------------------------------------------------- the worker

const quiet = { log: () => {}, error: () => {} };
const GOOD: RunnerReport = JSON.parse(readFileSync("tests/fixtures/runner-reports/nodb.json", "utf8"));
const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;
const sample = sampleProject("good");
const contentOf = (p: string) => sample.files.find((f) => f.path === p)!.content;
const RESULT: PipelineResult = {
  spec: "S",
  frontend: file("app/page.tsx", contentOf("app/page.tsx")) + file("app/login/page.tsx", contentOf("app/login/page.tsx")),
  backend: file("app/api/items/route.ts", contentOf("app/api/items/route.ts")),
  database: contentOf("prisma/schema.prisma"),
  qa: "Q",
  warnings: [],
  qaPending: true,
  flowPending: true,
  pagesPending: false,
};
const AI_OK = async (): Promise<AiResult> => ({ text: "x", provider: "gemini", model: "m", attempts: [] as AiAttempt[], tokensIn: 1, tokensOut: 1, truncated: false });
const RUNNER_STEPS = STEPS.map(([name]) => name);

/** One paid build through the real job runner and verify loop, with a sandbox that does (live) or does not report its steps. */
async function buildWith(live: boolean) {
  const lines: Record<string, unknown>[] = [];
  const log = { log: (...a: unknown[]) => void (a[0] === "STAGE" && lines.push(JSON.parse(String(a[1])))), error: () => {} };
  const store = new MemoryQueueStore(() => new Date());
  const queue = createQueue(store);
  await queue.enqueue({ userId: "u1", historyId: "h1", payload: { prompt: "a bakery", tier: "STANDARD", cost: 5, tokenBalance: 3 } });
  const job = (await queue.claimNext("w1"))!;
  const sandbox: Sandbox = {
    name: "fake",
    requiresDatabase: false,
    async verify(input: VerifyInput) {
      if (live)
        for (const name of RUNNER_STEPS) {
          input.onStep?.({ name, status: "working" });
          input.onStep?.({ name, status: "ok", ms: 2000 });
        }
      return { ...GOOD, steps: RUNNER_STEPS.map((name) => ({ name, status: "ok" as const, ms: 2000, output: "" })) };
    },
  };
  const deps: RunnerDeps = {
    queue,
    workerId: "w1",
    generate: AI_OK,
    pipeline: async (_in, { emit }) => {
      for (const agent of ["spec", "frontend", "backend", "database"]) emit({ type: "agent", agent, status: "start" });
      for (const agent of ["database", "backend", "spec", "frontend"]) emit({ type: "agent", agent, status: "done" });
      return RESULT;
    },
    verify: (i) => verifyAndRepair({ spec: i.spec, parts: i.parts }, { sandbox, callAI: i.callAI, emit: i.emit, deadline: i.deadline, log: quiet, sleep: async () => {} }),
    saveResult: async () => true,
    failBuild: async () => true,
    log,
    heartbeatMs: 10_000,
  };
  expect(await runJob(job, deps)).toBe("DONE");
  const events = (store.events.get(job.id) ?? []).sort((a, b) => a.seq - b.seq).map((e) => JSON.parse(e.data) as ProgressEvent);
  return { lines, events };
}

describe("the worker window", () => {
  it("prints one STAGE line for every check step as it starts and as it ends", async () => {
    const { lines } = await buildWith(true);
    for (const step of RUNNER_STEPS) {
      const stage = `check:${checkGroupOf(step).key}`;
      expect(lines, step).toContainEqual({ buildId: "h1", stage, step, status: "working", round: 1 });
      expect(lines, step).toContainEqual({ buildId: "h1", stage, step, status: "done", round: 1, seconds: 2 });
    }
    const brief = lines.map((l) => `${l.stage}:${l.status}`);
    expect(brief).toEqual(expect.arrayContaining(["build:working", "agent:spec:working", "agent:frontend:done", "check:working", "check:done", "build:done"]));
    expect(brief.filter((b) => b === "check:compile:done")).toHaveLength(1); // not printed a second time from the round's summary
    expect(lines.find((l) => l.stage === "check" && l.status === "done")).toMatchObject({ round: 1, problems: 0 });
  });

  it("a sandbox that cannot report live still gets one STAGE line per step, from the round's result", async () => {
    const { lines } = await buildWith(false);
    for (const step of RUNNER_STEPS) expect(lines, step).toContainEqual({ buildId: "h1", stage: `check:${checkGroupOf(step).key}`, step, status: "done", round: 1, seconds: 2 });
  });

  it("the build's stored events show every check step in the panel, and the time limit", async () => {
    const { events } = await buildWith(true);
    expect(events[0]).toMatchObject({ type: "started", attempt: 1, limitMs: 40 * 60_000 });
    expect(events.filter((e) => e.type === "check")).toHaveLength(RUNNER_STEPS.length * 2);
    const t = Date.now();
    const s = events.reduce((acc, e) => applyProgress(acc, e, t), newProgress(t));
    const check = progressView(s, t, { free: false }).rows.find((r) => r.key === "check")!;
    expect(check.status).toBe("done");
    expect(check.sub!.map((x) => [x.key, x.status])).toEqual(CHECK_GROUPS.filter((g) => g.weight > 0).map((g) => [g.key, "done"]));
  });

  it("a log line never breaks a build", () => {
    const stage = stageLogger("h1", { log: () => { throw new Error("closed pipe"); } });
    expect(() => stage({ type: "agent", agent: "spec", status: "start" })).not.toThrow();
    expect(() => stage({ type: "verify", status: "passed", round: 0, steps: "nonsense" })).not.toThrow();
  });
});

describe("the sandbox runner's live steps", () => {
  it("prints one STEP line per change and sends the latest status of every step to the progress file", async () => {
    const lines: string[] = [];
    const uploads: string[] = [];
    let t = 1000;
    const p = progressReporter({ write: (l: string) => void lines.push(l), upload: async (body: string) => void uploads.push(body), minGapMs: 0, now: () => t });
    p.step("install", "working");
    t += 4000;
    p.step("install", "ok", 3999);
    p.step("install", "ok", 3999); // the same news twice is printed once
    p.step("security", "working");
    t += 1500;
    p.step("security", "ok", 0); // a step that measured no time: the time since it started
    await p.flush();
    expect(lines).toEqual([
      '[runner] STEP {"name":"install","status":"working"}',
      '[runner] STEP {"name":"install","status":"ok","ms":3999}',
      '[runner] STEP {"name":"security","status":"working"}',
      '[runner] STEP {"name":"security","status":"ok","ms":1500}',
    ]);
    expect(JSON.parse(uploads.at(-1)!)).toEqual({ steps: [{ name: "install", status: "ok", ms: 3999 }, { name: "security", status: "ok", ms: 1500 }] });
    expect(p.steps()).toEqual(JSON.parse(uploads.at(-1)!).steps);
  });

  it("a failing upload or a closed output never breaks the check", async () => {
    const p = progressReporter({ write: () => { throw new Error("closed"); }, upload: async () => { throw new Error("HTTP 403"); }, minGapMs: 0 });
    expect(() => p.step("build", "working")).not.toThrow();
    await expect(p.flush()).resolves.toBeUndefined();
  });

  it("the runner reports every step it records, and the extra 'working' moments of the long steps", () => {
    const src = readFileSync("sandbox/runner.mjs", "utf8");
    expect(src).toMatch(/const record = \([^)]*\) => \{\s*progress\.step\(name, st, ms\);/);
    expect(src).toMatch(/const exec = async \([^)]*\) => \{\s*progress\.step\(name, "working"\);/);
    for (const step of ["audit", "db-push", "smoke", "journeys", "browser", "security"]) expect(src, step).toContain(`progress.step("${step}", "working")`);
    expect(src).toContain("RUNNER_PROGRESS_URI");
  });
});
