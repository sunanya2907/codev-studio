// The agents ask the person (no more Advanced Build), and "Notify me by email":
// - the planning chat (lib/planning.ts, /api/clarify, editor/usePlanning.ts, editor/PlanningChat.tsx): Agent 1 asks round after
//   round until nothing is unclear; free; the build gets every answer; "Build now" any time
// - a key moment during the build: the repairs are stuck -> the build asks "try once more / stop and refund", waits 10 minutes
//   (the clock is paused), then takes the safe default (lib/build/verify-loop.ts, job-runner.ts, queue.ts, the answer endpoint,
//   the progress panel)
// - prices: website 5, app 8
// - "Notify me by email" for website and app builds (lib/build-notify.ts, queue.ts, job-runner.ts, the notify endpoint)
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { mocks } = vi.hoisted(() => ({
  mocks: { auth: vi.fn(), generateText: vi.fn(), answer: vi.fn(), setNotify: vi.fn() },
}));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/consent-guard", () => ({ consentMissing: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ LIMITS: { freeAiPerUser: { max: 40, windowMs: 1 } }, rateLimit: async () => ({ ok: true }), tooManyRequests: () => new Response(null, { status: 429 }) }));
vi.mock("@/lib/activity", () => ({ logActivity: async () => {} }));
vi.mock("@/lib/debug-agent", () => ({ reportError: async () => {} }));
vi.mock("@/lib/ai", async () => {
  const types = await vi.importActual<typeof import("@/lib/ai/types")>("@/lib/ai/types");
  return { AiNotConfiguredError: types.AiNotConfiguredError, aiConfigured: () => true, generateText: mocks.generateText };
});
vi.mock("@/lib/build/queue-store", () => ({ queue: { answer: mocks.answer, setNotify: mocks.setNotify } }));

import {
  cleanAnswers,
  DECIDE_FOR_ME,
  parsePlanReply,
  planningBuildPrompt,
  planningPrompt,
  PLANNING_MAX_QUESTIONS,
  PLANNING_MAX_ROUNDS,
} from "@/lib/planning";
import { answersOf, startPlan, withAnswer, withFailure, withReply, withSent, type PlanningState } from "@/app/orchestrate/editor/usePlanning";
import PlanningChat from "@/app/orchestrate/editor/PlanningChat";
import NotifyButton from "@/app/orchestrate/editor/NotifyButton";
import { APP_BUILD_COST, BUILD_COST, buildCostFor } from "@/lib/plans";
import { BUILD_PROMPT_MAX } from "@/lib/prompt-limits";
import { createQueue, type BuildQueue, type JobRow } from "@/lib/build/queue";
import { MemoryQueueStore } from "./memory-queue-store";
import { runJob, ASK_WAIT_MS, type RunnerDeps, type VerifyInput } from "@/lib/build/job-runner";
import type { PipelineResult } from "@/lib/build/pipeline";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import { STUCK_RETRY, STUCK_STOP, verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import type { AskAnswer, AskQuestion, RunnerReport, Sandbox } from "@/lib/build/verify-types";
import type { CallAI } from "@/lib/build/ai-call";
import type { AiAttempt, AiResult } from "@/lib/ai/types";
import { applyProgress, newProgress, progressView, STALL_MS } from "@/lib/build-progress";
import BuildProgress from "@/components/BuildProgress";
import { buildEmail, emailConfigured, studioLink } from "@/lib/build-notify";
import { sampleProject } from "../scripts/sample-project";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

// ---- element-tree helpers (hook-free pieces are called as plain functions) ----
type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function text(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (isValidElement(node)) {
    const el = node as El;
    if (typeof el.type === "function") return text((el.type as (p: unknown) => ReactNode)(el.props));
    return text(el.props.children);
  }
  return "";
}
function all(node: ReactNode, pred: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => all(n, pred, out));
  else if (isValidElement(node)) {
    const el = node as El;
    if (typeof el.type === "function") return all((el.type as (p: unknown) => ReactNode)(el.props), pred, out);
    if (pred(el)) out.push(el);
    all(el.props.children, pred, out);
  }
  return out;
}
const press = (el: El) => (el.props.onClick as () => void)();
const clickable = (node: ReactNode, label: string) => {
  const hits = all(node, (el) => typeof el.props.onClick === "function" && text(el).includes(label));
  if (!hits.length) throw new Error(`nothing clickable with "${label}"`);
  return hits[hits.length - 1];
};

// =================================================================================================================== prices
describe("prices: website 5, app 8, no Advanced Build", () => {
  it("one price per kind", () => {
    expect([BUILD_COST, APP_BUILD_COST]).toEqual([5, 8]);
    expect([buildCostFor("website"), buildCostFor("app")]).toEqual([5, 8]);
  });

  it("Advanced Build is gone everywhere (button, questions window, route, prices)", () => {
    expect(fs.existsSync(path.join(__dirname, "../components/BuildQuestions.tsx"))).toBe(false);
    for (const f of ["app/orchestrate/EditorClient.tsx", "app/orchestrate/editor/IdeaComposer.tsx", "app/api/orchestrate/route.ts", "app/api/clarify/route.ts", "lib/plans.ts", "lib/prompt-limits.ts"]) {
      expect(read(f), f).not.toMatch(/ADVANCED_|advancedCost|advancedMode|body\.advanced|mode: "advanced"|>\s*Advanced Build/);
    }
  });
});

// ======================================================================================================== the planning chat
describe("the planning chat: Agent 1's rounds (lib/planning.ts)", () => {
  it("the prompt carries the idea, every answer so far, the round, and the app wording for an App build", () => {
    const p = planningPrompt("A bakery shop", [{ question: "Who orders?", answer: "Walk-in customers" }], 1, "website");
    expect(p).toContain('Idea: """A bakery shop"""');
    expect(p).toContain("1. Who orders?\n   Answer: Walk-in customers");
    expect(p).toContain("this is round 2");
    expect(p).toContain(`ask up to ${PLANNING_MAX_QUESTIONS} NEW questions`);
    expect(p).toContain("Never ask again about something already answered");
    expect(planningPrompt("A cafe", [], 0, "app")).toContain("MOBILE APP");
    expect(planningPrompt("A cafe", [], 0, "app")).toContain("(none yet)");
  });

  it("Agent 1's answer is checked and cut to size; no usable questions = done", () => {
    const many = { done: false, questions: Array.from({ length: 9 }, (_, i) => ({ question: `Q${i}?`, options: ["a", "b", "c", "d", "e"] })) };
    const r = parsePlanReply("```json\n" + JSON.stringify(many) + "\n```", 2);
    expect(r.done).toBe(false);
    expect(r.questions).toHaveLength(PLANNING_MAX_QUESTIONS);
    expect(r.questions[0]).toEqual({ id: "r3q1", question: "Q0?", options: ["a", "b", "c", "d"] });
    expect(parsePlanReply('{"done":true,"summary":"A bakery site with orders."}', 0)).toEqual({ done: true, questions: [], summary: "A bakery site with orders." });
    expect(parsePlanReply('{"done":false,"questions":[{"question":""}]}', 0).done).toBe(true);
  });

  it("answers from the browser are cleaned; the build gets the idea plus every answer", () => {
    expect(cleanAnswers([{ question: "Q?", answer: "A" }, { question: "", answer: "x" }, "junk", { question: "Q2?", answer: "y".repeat(5000) }]).map((a) => a.answer.length)).toEqual([1, 600]);
    expect(cleanAnswers("nope")).toEqual([]);
    const built = planningBuildPrompt("A bakery", [{ question: "Pay online?", answer: "No, cash on delivery" }, { question: "Colours?", answer: DECIDE_FOR_ME }]);
    expect(built).toMatch(/^A bakery\n\nPLANNING ANSWERS/);
    expect(built).toContain("1. Pay online?\n   Answer: No, cash on delivery");
    expect(built).toContain(`2. Colours?\n   Answer: ${DECIDE_FOR_ME}`);
    expect(planningBuildPrompt("  A bakery  ", [])).toBe("A bakery");
    // the longest possible idea plus every round of questions and answers still fits the build request
    const longest = planningBuildPrompt("i".repeat(10_000), Array.from({ length: PLANNING_MAX_ROUNDS * PLANNING_MAX_QUESTIONS }, () => ({ question: "q".repeat(220), answer: "a".repeat(600) })));
    expect(BUILD_PROMPT_MAX).toBeGreaterThanOrEqual(longest.length);
  });

  it("the chat's steps: questions, answers, 'Decide for me' for the unanswered, next round, done", () => {
    let p: PlanningState = startPlan(" A bakery ", "website");
    expect(p).toMatchObject({ idea: "A bakery", status: "asking", rounds: [] });
    p = withReply(p, { done: false, questions: [{ id: "r1q1", question: "Delivery?", options: ["Yes", "No"] }, { id: "r1q2", question: "Colours?", options: [] }], summary: "" });
    expect(p.status).toBe("waiting");
    p = withAnswer(p, "r1q1", "Yes");
    expect(answersOf(p)).toEqual([{ question: "Delivery?", answer: "Yes" }]); // the open round counts what is typed
    p = withSent(p);
    expect(p.status).toBe("asking");
    expect(answersOf(p)).toEqual([{ question: "Delivery?", answer: "Yes" }, { question: "Colours?", answer: DECIDE_FOR_ME }]);
    expect(withAnswer(p, "r1q1", "No")).toBe(p); // a sent round cannot change
    p = withReply(p, { done: true, questions: [], summary: "A bakery with delivery." });
    expect(p).toMatchObject({ status: "done", summary: "A bakery with delivery." });
    expect(withFailure(startPlan("x", "app")).status).toBe("failed");
  });
});

describe("/api/clarify: one planning round", () => {
  const post = async (body: unknown) => {
    const { POST } = await import("@/app/api/clarify/route");
    return POST(new Request("http://x/api/clarify", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
  };
  beforeEach(() => {
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    mocks.generateText.mockReset();
  });

  it("asks Agent 1 with the answers so far and returns its questions", async () => {
    mocks.generateText.mockResolvedValue({ text: '{"done":false,"questions":[{"question":"Who are the customers?","options":["Families","Offices"]}]}' });
    const res = await post({ prompt: "A bakery", kind: "app", round: 1, answers: [{ question: "Delivery?", answer: "Yes" }] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ done: false, questions: [{ id: "r2q1", question: "Who are the customers?", options: ["Families", "Offices"] }], summary: "" });
    const prompt = mocks.generateText.mock.calls[0][0] as string;
    expect(prompt).toContain("1. Delivery?\n   Answer: Yes");
    expect(prompt).toContain("MOBILE APP");
    expect(mocks.generateText.mock.calls[0][1]).toMatchObject({ meta: { userId: "u1", purpose: "questions" } });
  });

  it(`stops asking after ${PLANNING_MAX_ROUNDS} rounds without an AI call; refuses a missing idea and strangers`, async () => {
    const res = await post({ prompt: "A bakery", round: PLANNING_MAX_ROUNDS, answers: [] });
    expect(await res.json()).toEqual({ done: true, questions: [], summary: "" });
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect((await post({ prompt: "  " })).status).toBe(400);
    mocks.auth.mockResolvedValue(null);
    expect((await post({ prompt: "A bakery" })).status).toBe(401);
  });
});

describe("the planning chat on screen", () => {
  const base = (over: Partial<PlanningState> = {}): PlanningState => ({
    idea: "A bakery shop",
    kind: "website",
    status: "waiting",
    summary: "",
    rounds: [{ questions: [{ id: "r1q1", question: "Delivery?", options: ["Yes", "No"] }, { id: "r1q2", question: "Colours?", options: ["Warm"] }], answers: { r1q1: "Yes" }, sent: false }],
    ...over,
  });
  const chat = (plan: PlanningState, extra: Record<string, unknown> = {}) => {
    const p = { plan, agentName: "Agent 1 · SRS", buildLabel: "Build Website (5 Tokens)", canBuild: true, onAnswer: vi.fn(), onSend: vi.fn(), onBuild: vi.fn(), onEdit: vi.fn(), ...extra };
    return { p, tree: PlanningChat(p as never) as ReactNode };
  };

  it("pick an answer, 'Decide for me', type your own, send, build now, edit the idea", () => {
    const { p, tree } = chat(base());
    press(clickable(tree, "No"));
    expect(p.onAnswer).toHaveBeenCalledWith("r1q1", "No");
    press(all(tree, (el) => el.props["aria-pressed"] !== undefined && text(el).includes("Decide for me"))[1]);
    expect(p.onAnswer).toHaveBeenCalledWith("r1q2", DECIDE_FOR_ME);
    const own = all(tree, (el) => el.type === "input")[1];
    (own.props.onChange as (e: unknown) => void)({ target: { value: "Cream and brown" } });
    expect(p.onAnswer).toHaveBeenCalledWith("r1q2", "Cream and brown");
    expect(text(tree)).toContain("Send answers (1 left to the agent)");
    press(clickable(tree, "Send answers"));
    expect(p.onSend).toHaveBeenCalled();
    press(clickable(tree, "Build now · Build Website (5 Tokens)"));
    expect(p.onBuild).toHaveBeenCalled();
    press(clickable(tree, "Edit idea"));
    expect(p.onEdit).toHaveBeenCalled();
    expect(text(tree)).toContain("Answering is free; tokens are charged only when the build starts");
  });

  it("while Agent 1 reads, Build waits; when done, the plain Build button and a summary", () => {
    const reading = chat(base({ status: "asking", rounds: [{ ...base().rounds[0], sent: true }] })).tree;
    expect(text(reading)).toContain("Reading your answers...");
    expect(clickable(reading, "Build now").props.disabled).toBe(true);
    const done = chat(base({ status: "done", summary: "A bakery with delivery.", rounds: [{ ...base().rounds[0], sent: true }] })).tree;
    expect(text(done)).toContain("I have everything I need (2 questions answered).");
    expect(text(done)).toContain("A bakery with delivery.");
    expect(text(done)).not.toContain("Send answers");
    expect(clickable(done, "Build Website (5 Tokens)").props.disabled).toBe(false);
    expect(text(chat(base({ status: "failed", rounds: [] })).tree)).toContain("You can build now");
  });

  it("the editor: Build starts the planning chat (after the plan and token check); the build gets every answer", () => {
    const src = read("app/orchestrate/EditorClient.tsx");
    expect(src).toMatch(/const handleBuildApp = \(\) => \{\s*if \(!prompt\.trim\(\) \|\| isAsking \|\| !billingReady \|\| !canPayForBuild\(\)\) return;\s*planning\.start\(prompt, buildKind\);/);
    expect(src).toContain("const finalPrompt = planningBuildPrompt(plan.idea, answersOf(plan));");
    expect(src).toMatch(/\{plan \? \(\s*<PlanningChat/);
    expect(src).toContain("planning.reset();"); // New Chat
  });
});

// ======================================================================================== a question during the build: queue
describe("answer slots (lib/build/queue.ts): the first answer counts", () => {
  let store: MemoryQueueStore;
  let queue: BuildQueue;
  let job: JobRow;
  beforeEach(async () => {
    store = new MemoryQueueStore(() => new Date());
    queue = createQueue(store);
    await queue.enqueue({ userId: "u1", historyId: "h1", payload: {} });
    job = (await queue.claimNext("w1"))!;
  });

  it("the owner answers once; strangers and finished builds cannot; the default never overwrites an answer", async () => {
    expect(await queue.readAnswer(job.id, 1)).toBeNull();
    expect(await queue.answer("u2", job.id, 1, "retry")).toBe("not-found");
    expect(await queue.answer("u1", job.id, 1, "retry")).toBe("ok");
    expect(await queue.answer("u1", job.id, 1, "stop")).toBe("taken");
    expect(await queue.readAnswer(job.id, 1)).toEqual({ choice: "retry", by: "you" });
    expect(await queue.decide(job.id, 1, "stop")).toEqual({ choice: "retry", by: "you" });
    expect(await queue.decide(job.id, 2, "stop")).toEqual({ choice: "stop", by: "timeout" });
    expect(await queue.answer("u1", job.id, 2, "retry")).toBe("taken"); // too late: the wait ran out
    // the answers never show up in the progress poll
    expect((await queue.poll("u1", job.id, 0))!.events).toEqual([]);
    await queue.finish(job.id, "w1", "DONE");
    expect(await queue.answer("u1", job.id, 3, "retry")).toBe("closed");
  });

  it("'Notify me by email': the last switch counts, only for the owner's open build", async () => {
    expect(await queue.notifyWanted(job.id)).toBe(false);
    expect(await queue.setNotify("u2", job.id, true)).toBe("not-found");
    expect(await queue.setNotify("u1", job.id, true)).toBe("ok");
    expect(await queue.notifyWanted(job.id)).toBe(true);
    expect(await queue.setNotify("u1", job.id, false)).toBe("ok");
    expect(await queue.notifyWanted(job.id)).toBe(false);
    await queue.finish(job.id, "w1", "FAILED");
    expect(await queue.setNotify("u1", job.id, true)).toBe("closed");
  });
});

// ================================================================================== a question during the build: job runner
describe("the job runner asks, waits with the clock paused, and emails when asked to", () => {
  const RESULT: PipelineResult = { spec: "S", frontend: "F", backend: "B", database: "D", qa: "Q", warnings: [], qaPending: false, flowPending: false, pagesPending: false };
  const quiet = { log: () => {}, error: () => {} };
  let store: MemoryQueueStore;
  let queue: BuildQueue;
  let job: JobRow;
  let t: number;
  const Q: AskQuestion = { question: "Stuck. Try again?", options: [{ id: "retry", label: "Try once more" }, { id: "stop", label: "Stop" }], defaultId: "stop" };
  beforeEach(async () => {
    t = 1_000_000;
    store = new MemoryQueueStore(() => new Date(t));
    queue = createQueue(store, { now: () => new Date(t) });
    await queue.enqueue({ userId: "u1", historyId: "h1", payload: { prompt: "A bakery website", tier: "STANDARD", cost: 5, tokenBalance: 10 } });
    job = (await queue.claimNext("w1"))!;
  });
  const eventsOf = () => (store.events.get(job.id) ?? []).sort((a, b) => a.seq - b.seq).map((e) => JSON.parse(e.data) as Record<string, unknown>);
  const OK: VerifyOutcome = { status: "passed", ok: true, parts: { frontend: "F", backend: "B", database: "D" }, rounds: [], errors: [], report: null, degraded: false, security: null, journeys: null, browser: null, browserShots: [], message: "ok" };

  const run = async (opts: { answerAfterPolls?: number; choice?: string; notify?: RunnerDeps["notify"]; failVerify?: boolean }) => {
    let got: AskAnswer | null = null;
    let deadlineSeenByAI = 0;
    let verifyDeadline = 0;
    let polls = 0;
    const generate = async (_p: string, o?: { deadline?: number }): Promise<AiResult> => {
      deadlineSeenByAI = o?.deadline ?? 0;
      return { text: "x", provider: "gemini", model: "m", attempts: [] as AiAttempt[], tokensIn: 1, tokensOut: 1, truncated: false };
    };
    const d: RunnerDeps = {
      queue,
      workerId: "w1",
      generate,
      pipeline: async () => RESULT,
      saveResult: async () => true,
      failBuild: async () => true,
      saveDraft: async () => {},
      log: quiet,
      heartbeatMs: 10_000_000,
      now: () => t,
      askPollMs: 3_000,
      notify: opts.notify,
      sleep: async (ms) => {
        t += ms; // the wait passes on the fake clock
        if (++polls === opts.answerAfterPolls) await queue.answer("u1", job.id, 1, opts.choice ?? "retry");
      },
      verify: async (input: VerifyInput) => {
        verifyDeadline = input.deadline;
        got = await input.ask!(Q);
        await input.callAI("fix it", { agent: "fixer" });
        return opts.failVerify ? { ...OK, status: "unfixed", ok: false, message: "Stopped early" } : OK;
      },
    };
    const outcome = await runJob(job, d);
    return { outcome, got: got as AskAnswer | null, deadlineSeenByAI, verifyDeadline };
  };

  it("the person answers: their choice counts, the wait moves the clock on, the panel gets question and answered", async () => {
    const r = await run({ answerAfterPolls: 3, choice: "retry" });
    expect(r.outcome).toBe("DONE");
    expect(r.got).toEqual({ choice: "retry", by: "you", waitedMs: 9_000 });
    expect(r.deadlineSeenByAI).toBe(r.verifyDeadline + 9_000); // the AI calls after the question still get their full time
    const ev = eventsOf();
    expect(ev.find((e) => e.type === "question")).toEqual({ type: "question", qid: 1, question: Q.question, options: Q.options, defaultId: "stop", waitMs: ASK_WAIT_MS });
    expect(ev.find((e) => e.type === "answered")).toEqual({ type: "answered", qid: 1, choice: "retry", label: "Try once more", by: "you", waitedMs: 9_000 });
  });

  it("no answer in 10 minutes: the safe default, written into the slot so a late answer cannot change it", async () => {
    const r = await run({});
    expect(r.got).toEqual({ choice: "stop", by: "timeout", waitedMs: ASK_WAIT_MS });
    expect(await queue.answer("u1", job.id, 1, "retry")).not.toBe("ok");
  });

  it("an answer that is not one of the options counts as the default", async () => {
    const r = await run({ answerAfterPolls: 1, choice: "rm-rf" });
    expect(r.got).toMatchObject({ choice: "stop", by: "you" });
  });

  it("'Notify me by email': an email for the question and for the result, only when switched on", async () => {
    const sent: string[] = [];
    const notify: RunnerDeps["notify"] = async (_u, what, info) => void sent.push(`${what}:${info.kind}:${info.question ?? ""}`);
    await run({ answerAfterPolls: 1, notify });
    expect(sent).toEqual([]); // not switched on
    await setupAgain();
    await queue.setNotify("u1", job.id, true);
    await run({ answerAfterPolls: 1, notify });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual(["question:website:Stuck. Try again?", "done:website:"]);
    await setupAgain();
    await queue.setNotify("u1", job.id, true);
    sent.length = 0;
    await run({ answerAfterPolls: 1, notify, failVerify: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.at(-1)).toBe("failed:website:");
  });

  it("an email problem never changes the build", async () => {
    await queue.setNotify("u1", job.id, true);
    const r = await run({ answerAfterPolls: 1, notify: async () => Promise.reject(new Error("SMTP down")) });
    expect(r.outcome).toBe("DONE");
  });

  async function setupAgain() {
    await queue.enqueue({ userId: "u1", historyId: `h${Math.random()}`, payload: { prompt: "A bakery website", tier: "STANDARD", cost: 5, tokenBalance: 10 } });
    job = (await queue.claimNext("w1"))!;
  }
});

// ================================================================================== a question during the build: verify loop
describe("the verify loop asks when the repairs are stuck", () => {
  const TYPE_ERROR: RunnerReport = JSON.parse(read("tests/fixtures/runner-reports/type-error.json"));
  const sample = sampleProject("good");
  const file = (p: string, body: string) => `=== FILE: ${p} ===\n${body}\n\n`;
  const BROKEN = 'export default function Home() { const n: number = "three"; return <p>{n}</p>; }';
  const parts = () => ({
    frontend: file("app/page.tsx", BROKEN) + file("app/login/page.tsx", "export default function L() { return <p>l</p>; }"),
    backend: file("app/api/items/route.ts", sample.files.find((f) => f.path === "app/api/items/route.ts")!.content),
    database: sample.files.find((f) => f.path === "prisma/schema.prisma")!.content,
  });
  const loop = async (ask: VerifyLoopDeps["ask"] | undefined, over: Partial<VerifyLoopDeps> = {}) => {
    let runs = 0;
    const sandbox: Sandbox = { name: "fake", requiresDatabase: false, async verify() { runs++; return TYPE_ERROR; } };
    const fixer: CallAI = async () => file("app/page.tsx", BROKEN); // never fixes it
    const logs: string[] = [];
    const o = await verifyAndRepair({ spec: "x", parts: parts() }, { sandbox, callAI: fixer, emit: () => {}, deadline: Date.now() + 60 * 60_000, maxRepairs: 6, sleep: async () => {}, log: { log: (...a: unknown[]) => logs.push(a.join(" ")), error: () => {} }, ...(ask ? { ask } : {}), ...over });
    return { o, runs, logs };
  };

  it("'Try once more': exactly one more round, written another way; still stuck = stop, never asked twice", async () => {
    const ask = vi.fn(async (): Promise<AskAnswer> => ({ choice: STUCK_RETRY, by: "you", waitedMs: 5_000 }));
    const { o, runs } = await loop(ask);
    expect(ask).toHaveBeenCalledTimes(1);
    const q = (ask.mock.calls[0] as unknown as [AskQuestion])[0];
    expect(q.defaultId).toBe(STUCK_STOP);
    expect(q.options.map((x) => x.id)).toEqual([STUCK_RETRY, STUCK_STOP]);
    expect(q.question).toMatch(/still not fixed after 2 tries \(app\/page\.tsx/);
    expect(runs).toBe(4); // the first check, a patch, a rewrite, ONE more rewrite, then stop
    expect(o.status).toBe("unfixed");
    expect(o.message).toMatch(/^Stopped early to save cost: 2 repair rounds in a row did not reduce the errors/);
  });

  it("'Stop and return my tokens' stops at once and says the person chose it; no answer says so too", async () => {
    const you = await loop(async () => ({ choice: STUCK_STOP, by: "you", waitedMs: 1_000 }));
    expect(you.runs).toBe(3);
    expect(you.o.message).toMatch(/^Stopped early to save cost: you chose to stop when the repairs were stuck/);
    const nobody = await loop(async () => ({ choice: STUCK_STOP, by: "timeout", waitedMs: 10 * 60_000 }));
    expect(nobody.o.message).toContain("and there was no answer to the question within 10 minutes");
    expect(nobody.logs.some((l) => l.startsWith("STUCK QUESTION"))).toBe(true);
  });

  it("without a way to ask (version checks, tests), or without time for another round, it stops as before", async () => {
    const plain = await loop(undefined);
    expect(plain.runs).toBe(3);
    const ask = vi.fn(async (): Promise<AskAnswer> => ({ choice: STUCK_RETRY, by: "you", waitedMs: 0 }));
    const short = await loop(ask, { deadline: Date.now() + 3 * 60_000 }); // a check fits, a fix and another check would not
    expect(ask).not.toHaveBeenCalled();
    expect(short.o.status).not.toBe("passed");
  });

  it("the wait does not count against the build's time: a 10 minute wait with 5 minutes left still gets its extra round", async () => {
    // 5 min 30 s left when asked: enough for one more fix and check; the 10 minute wait is added to the deadline
    let t = 0;
    const now = () => t;
    const ask = vi.fn(async (): Promise<AskAnswer> => {
      t += 10 * 60_000;
      return { choice: STUCK_RETRY, by: "you", waitedMs: 10 * 60_000 };
    });
    const { runs } = await loop(ask, { now, deadline: 5.5 * 60_000 });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(runs).toBe(4);
  });
});

// ========================================================================================== a question during the build: panel
describe("the progress panel shows the question and pauses its clock", () => {
  const T0 = 1_000_000;
  const asked = () => {
    let s = newProgress(T0);
    s = applyProgress(s, { seq: 1, type: "started", attempt: 1, limitMs: 40 * 60_000 }, T0);
    s = applyProgress(s, { seq: 2, type: "check", round: 0, step: "typecheck", status: "working" }, T0 + 1000);
    return applyProgress(s, { seq: 3, type: "question", qid: 1, question: "Stuck. Try again?", options: [{ id: "retry", label: "Try once more" }, { id: "stop", label: "Stop and return my tokens" }], defaultId: "stop", waitMs: 600_000 }, T0 + 2000);
  };

  it("the question, its default and the minutes left; no 'still working' notice while it waits", () => {
    const v = progressView(asked(), T0 + 2000 + STALL_MS + 60_000, { free: false });
    expect(v.question).toEqual({ qid: 1, question: "Stuck. Try again?", options: [{ id: "retry", label: "Try once more" }, { id: "stop", label: "Stop and return my tokens" }], defaultId: "stop", defaultLabel: "Stop and return my tokens", secondsLeft: 600 - 120 });
    expect(v.now).toBe("Agent 5 has a question for you. The build waits for your answer (the time limit is paused).");
    expect(v.notice).toBeNull();
    expect(v.announce).toBe("The build has a question for you.");
    expect(v.activity[0].text).toBe("A question for you: the build waits for your answer");
  });

  it("answered: the card goes, the time limit grows by the wait, the activity says what was chosen", () => {
    const s = applyProgress(asked(), { seq: 4, type: "answered", qid: 1, choice: "retry", label: "Try once more", by: "you", waitedMs: 180_000 }, T0 + 182_000);
    const v = progressView(s, T0 + 183_000, { free: false });
    expect(v.question).toBeNull();
    expect(s.limitMs).toBe(43 * 60_000);
    expect(v.limit).toBe("max 43 min");
    expect(v.activity[0].text).toBe("You answered: Try once more");
    const late = applyProgress(asked(), { seq: 4, type: "answered", qid: 1, choice: "stop", label: "Stop and return my tokens", by: "timeout", waitedMs: 600_000 }, T0 + 602_000);
    expect(progressView(late, T0 + 603_000, { free: false }).activity[0].text).toBe("No answer in time, so: Stop and return my tokens");
    expect(applyProgress(asked(), { seq: 4, type: "error", error: "x" }, T0 + 3000).question).toBeNull();
  });

  it("the card's buttons send the answer; the editor sends it to the answer endpoint", () => {
    const live = applyProgress(newProgress(Date.now()), { seq: 1, type: "question", qid: 1, question: "Stuck. Try again?", options: [{ id: "retry", label: "Try once more" }, { id: "stop", label: "Stop and return my tokens" }], defaultId: "stop", waitMs: 600_000 }, Date.now());
    const html = renderToStaticMarkup(createElement(BuildProgress, { free: false, progress: live, inline: true, onAnswer: async () => true }));
    expect(html).toContain('data-testid="build-question"');
    expect(html).toContain("Try once more");
    expect(html.replace(/<!-- -->/g, "")).toContain("No answer in 10 min: &quot;Stop and return my tokens&quot;");
    const src = read("app/orchestrate/EditorClient.tsx");
    expect(src).toContain("fetch(`/api/orchestrate/jobs/${encodeURIComponent(jobId)}/answer`");
    expect(src).toContain("onAnswer={answerBuildQuestion}");
  });
});

describe("POST /api/orchestrate/jobs/<id>/answer", () => {
  const post = async (body: unknown) => {
    const { POST } = await import("@/app/api/orchestrate/jobs/[id]/answer/route");
    return POST(new Request("http://x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: "job1" }) });
  };
  beforeEach(() => {
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    mocks.answer.mockReset();
  });

  it("saves a valid answer of the owner; refuses junk, strangers and second answers", async () => {
    mocks.answer.mockResolvedValue("ok");
    expect((await post({ qid: 1, choice: "retry" })).status).toBe(200);
    expect(mocks.answer).toHaveBeenCalledWith("u1", "job1", 1, "retry");
    expect((await post({ qid: 0, choice: "retry" })).status).toBe(400);
    expect((await post({ qid: 1, choice: "<script>" })).status).toBe(400);
    mocks.answer.mockResolvedValue("taken");
    expect((await post({ qid: 1, choice: "stop" })).status).toBe(409);
    mocks.answer.mockResolvedValue("not-found");
    expect((await post({ qid: 1, choice: "stop" })).status).toBe(404);
    mocks.auth.mockResolvedValue(null);
    expect((await post({ qid: 1, choice: "stop" })).status).toBe(401);
  });
});

// =========================================================================================================== email
describe("'Notify me by email' (website and app builds)", () => {
  it("the emails: ready, stopped, a question; plain text; a link only to the public studio", () => {
    const env = { STUDIO_PUBLIC_URL: "https://buildcore.com/", EMAIL_SERVER: "smtp://x", EMAIL_FROM: "a@b.c" };
    const done = buildEmail("done", { kind: "website", idea: "A website for Sunrise Bakery\nmore" }, env);
    expect(done.subject).toBe("Your website is ready: A website for Sunrise Bakery");
    expect(done.text).toContain("https://buildcore.com/orchestrate");
    const q = buildEmail("question", { kind: "app", idea: "A cafe app", question: "Try once more?", minutes: 10 }, env);
    expect(q.subject).toBe("Your app build has a question for you");
    expect(q.text).toContain('"Try once more?"');
    expect(q.text).toContain("within 10 minutes");
    expect(buildEmail("failed", { kind: "app", idea: "A cafe app", message: "It did not pass." }, env).text).toContain("Your tokens were returned.");
    expect(studioLink({ AUTH_URL: "http://localhost:3000" })).toBeNull(); // a worker on a PC: no link to localhost
    expect(studioLink({ AUTH_URL: "https://build-core-sigma.vercel.app" })).toBe("https://build-core-sigma.vercel.app/orchestrate");
    expect(buildEmail("done", { kind: "website", idea: "x" }, {}).text).toContain("Open Build Core to see it.");
    expect(emailConfigured({ EMAIL_SERVER: "smtp://x" })).toBe(false);
  });

  it("the button: a switch, remembered, on the planning chat and the building screen, for website and app", () => {
    const off = NotifyButton({ on: false, email: "asha@example.com", note: "", onToggle: vi.fn() }) as ReactNode;
    expect(text(off)).toContain("Notify me by email");
    const toggle = vi.fn();
    const on = NotifyButton({ on: true, email: "asha@example.com", note: "Email is not set up on this server.", onToggle: toggle }) as ReactNode;
    expect(text(on)).toContain("Email notification on");
    expect(text(on)).toContain("Email is not set up on this server.");
    press(all(on, (el) => el.props.role === "switch")[0]);
    expect(toggle).toHaveBeenCalled();
    const src = read("app/orchestrate/EditorClient.tsx");
    expect(src).toContain('window.localStorage.getItem("bc-notify-email") === "1"');
    expect(src).toContain("notify={notifyButton}"); // the planning chat
    expect(src).toMatch(/Building your website"\}<\/h2>\s*<div className="flex items-center gap-2">\s*\{notifyButton\}/); // the building screen
    expect(src).toContain("if (notifyPref) void sendNotify(queued.jobId, true);");
  });

  it("POST /api/orchestrate/jobs/<id>/notify: only with email set up, only a true/false switch", async () => {
    const { POST } = await import("@/app/api/orchestrate/jobs/[id]/notify/route");
    const call = (body: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: "job1" }) });
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    vi.stubEnv("EMAIL_SERVER", "");
    expect((await call({ on: true })).status).toBe(503);
    vi.stubEnv("EMAIL_SERVER", "smtp://x");
    vi.stubEnv("EMAIL_FROM", "a@b.c");
    mocks.setNotify.mockResolvedValue("ok");
    expect((await call({ on: true })).status).toBe(200);
    expect(mocks.setNotify).toHaveBeenCalledWith("u1", "job1", true);
    expect((await call({ on: "yes" })).status).toBe(400);
    mocks.setNotify.mockResolvedValue("closed");
    expect((await call({ on: false })).status).toBe(409);
    vi.unstubAllEnvs();
  });
});

// ============================================================ fixes from the failed Sunrise Bakery build (23 Dec 2026, worker log)
describe("the Sunrise Bakery build: what went wrong, fixed", () => {
  const BAKERY = `A website for "Sunrise Bakery", a small bakery in Pune.
Pages:
- Menu: all products as cards (photo, name, price in rupees, category: Breads, Cakes, Cookies), with a category filter
- Cart and checkout: change quantity, remove items, total, then name, phone, address and pickup or delivery; place the order (pay on delivery, no online payment)
Admin (only for the admin): add, edit and delete products; see all orders and change their status.`;

  it("the repairs were working, but the error list is cut at 25: progress now counts every error (60 -> 40 -> 30 is progress)", async () => {
    const TYPE_ERROR: RunnerReport = JSON.parse(read("tests/fixtures/runner-reports/type-error.json"));
    const GOOD: RunnerReport = JSON.parse(read("tests/fixtures/runner-reports/nodb.json"));
    const withErrors = (n: number): RunnerReport => ({
      ...TYPE_ERROR,
      steps: TYPE_ERROR.steps.map((s) => (s.name === "typecheck" ? { ...s, output: Array.from({ length: n }, (_, i) => `app/p${i}/page.tsx(1,1): error TS2322: Type 'string' is not assignable to type 'number'.`).join("\n") } : s)),
    });
    const counts = [60, 40, 30];
    let round = 0;
    const sandbox: Sandbox = { name: "fake", requiresDatabase: false, async verify() { const r = round < counts.length ? withErrors(counts[round]) : GOOD; round++; return r; } };
    const sample = sampleProject("good");
    const file = (p: string, body: string) => `=== FILE: ${p} ===\n${body}\n\n`;
    const parts = { frontend: file("app/page.tsx", "export default function H() { return <h1>Home</h1>; }"), backend: file("app/api/items/route.ts", sample.files.find((f) => f.path === "app/api/items/route.ts")!.content), database: sample.files.find((f) => f.path === "prisma/schema.prisma")!.content };
    const fixed: string[] = [];
    const fixer: CallAI = async () => {
      fixed.push("x");
      return file(`app/p${fixed.length}/page.tsx`, "export default function P() { return null; }");
    };
    const o = await verifyAndRepair({ spec: "x", parts }, { sandbox, callAI: fixer, emit: () => {}, deadline: Date.now() + 60 * 60_000, maxRepairs: 5, sleep: async () => {}, log: { log: () => {}, error: () => {} } });
    expect(o.status).toBe("passed"); // before: "Stopped early ... (errors per check: 25 -> 25 -> 25)"
    expect(o.rounds.map((r) => r.errors)).toEqual([60, 40, 30, 0]);
    expect(o.rounds.length).toBe(4);
  });

  it("'pay on delivery, no online payment': no Razorpay / Stripe block, not from the words, not as a shop, not from the shop template", async () => {
    const { blocksFor, noOnlinePayment, NO_ONLINE_PAYMENT_RULE } = await import("@/lib/blocks/catalog");
    const { pickIndustry, withIndustryBlocks } = await import("@/lib/industries");
    const { contractPrompt, srsPrompt } = await import("@/lib/agents");
    expect(noOnlinePayment(BAKERY)).toBe(true);
    const shop = pickIndustry(BAKERY);
    expect(shop?.id).toBe("shop");
    const ids = (bs: { id: string }[]) => bs.map((b) => b.id);
    expect(ids(withIndustryBlocks(blocksFor({ idea: BAKERY, shop: true }), shop, BAKERY))).not.toContain("payments");
    expect(contractPrompt(BAKERY)).toContain(NO_ONLINE_PAYMENT_RULE);
    expect(srsPrompt(BAKERY)).toContain(NO_ONLINE_PAYMENT_RULE);
    // a shop that does take payments online keeps them
    const online = "An online cake shop with cart, checkout and UPI payment";
    expect(noOnlinePayment(online)).toBe(false);
    expect(ids(withIndustryBlocks(blocksFor({ idea: online, shop: true }), pickIndustry(online), online))).toContain("payments");
    expect(contractPrompt(online)).not.toContain("NO online payment");
    // code that already uses the payments block keeps it (a customization never removes it)
    const paying = "=== FILE: lib/payments.ts ===\nexport {}\n";
    expect(ids(blocksFor({ idea: BAKERY, shop: true, code: [paying] }))).toContain("payments");
    for (const say of ["cash on delivery only", "Pay at pickup", "COD only", "without online payment", "payment on delivery"]) expect(noOnlinePayment(say), say).toBe(true);
    for (const say of ["online payment", "pay online with Razorpay", "payments via UPI"]) expect(noOnlinePayment(say), say).toBe(false);
  });

  it("the progress panel says 'website' on a website build and 'app' on an App build", () => {
    let s = newProgress(1_000);
    s = applyProgress(s, { seq: 1, type: "agent", agent: "spec", status: "start" }, 2_000);
    expect(progressView(s, 3_000, { free: false }).title).toBe("Your agents are building your website");
    expect(progressView(s, 3_000, { free: false, app: true }).title).toBe("Your agents are building your app");
  });

  it("the worker's early type check was off: the README says to prepare it once", () => {
    expect(read("README.md")).toContain("npm run early-check:prepare");
  });
});

describe("the worker log shows the full check's errors", () => {
  it("CHECK ERRORS: the total and the first lines with file, line, code and message", async () => {
    const { errorLines } = await import("@/lib/build/error-parser");
    const long = "x".repeat(300);
    expect(errorLines([{ step: "typecheck", file: "app/cart/page.tsx", line: 12, code: "TS2339", message: "Property 'items' does not exist\n  on type 'Order'.", fixable: true }, { step: "build", message: long, fixable: true }])).toEqual([
      "app/cart/page.tsx:12 TS2339 Property 'items' does not exist on type 'Order'.",
      `${"x".repeat(180)}...`,
    ]);
    expect(errorLines(Array.from({ length: 30 }, (_, i) => ({ step: "typecheck", file: `a${i}.ts`, message: "m", fixable: true })))).toHaveLength(12);
    const src = read("lib/build/verify-loop.ts");
    expect(src).toContain('if (found.length) log.log("CHECK ERRORS", JSON.stringify({ round, total: found.length, first: errorLines(found) }));');
  });
});
