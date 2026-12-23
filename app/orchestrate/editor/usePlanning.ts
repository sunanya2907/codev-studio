"use client";
import { useRef, useState } from "react";
import type { BuildKind } from "@/lib/app-mode";
import { DECIDE_FOR_ME, type PlanAnswer, type PlanQuestion, type PlanReply } from "@/lib/planning";

/** One round of Agent 1's questions and the person's answers to it (sent = the person answered and the next round was asked for). */
export type PlanRound = { questions: PlanQuestion[]; answers: Record<string, string>; sent: boolean };
/**
 * The planning chat. status: "asking" = Agent 1 is reading (a request is out); "waiting" = questions wait for the person;
 * "done" = Agent 1 has everything it needs; "failed" = the questions could not be prepared (the person can still build).
 */
export type PlanningState = { idea: string; kind: BuildKind; rounds: PlanRound[]; status: "asking" | "waiting" | "done" | "failed"; summary: string };

// ---- pure steps (tests/planning.test.ts) ----
export const startPlan = (idea: string, kind: BuildKind): PlanningState => ({ idea: idea.trim(), kind, rounds: [], status: "asking", summary: "" });
export function withReply(p: PlanningState, reply: PlanReply): PlanningState {
  if (reply.done || !reply.questions.length) return { ...p, status: "done", summary: reply.summary };
  return { ...p, status: "waiting", rounds: [...p.rounds, { questions: reply.questions, answers: {}, sent: false }] };
}
export const withFailure = (p: PlanningState): PlanningState => ({ ...p, status: "failed" });
export function withAnswer(p: PlanningState, qid: string, text: string): PlanningState {
  const i = p.rounds.length - 1;
  if (i < 0 || p.rounds[i].sent) return p;
  const rounds = p.rounds.slice();
  rounds[i] = { ...rounds[i], answers: { ...rounds[i].answers, [qid]: text } };
  return { ...p, rounds };
}
/** The open round is sent: an unanswered question is left to the agents ("You decide"). */
export function withSent(p: PlanningState): PlanningState {
  const i = p.rounds.length - 1;
  if (i < 0 || p.rounds[i].sent) return p;
  const r = p.rounds[i];
  const answers = Object.fromEntries(r.questions.map((q) => [q.id, (r.answers[q.id] ?? "").trim() || DECIDE_FOR_ME]));
  const rounds = p.rounds.slice();
  rounds[i] = { ...r, answers, sent: true };
  return { ...p, rounds, status: "asking" };
}
/** Every answer so far (sent rounds, and what is already typed in the open one), in the order asked. */
export function answersOf(p: PlanningState | null): PlanAnswer[] {
  if (!p) return [];
  return p.rounds.flatMap((r) =>
    r.questions.map((q) => ({ question: q.question, answer: (r.answers[q.id] ?? "").trim() || (r.sent ? DECIDE_FOR_ME : "") })).filter((a) => a.answer),
  );
}

/** The planning chat's state and its requests to /api/clarify (one per round, free). */
export function usePlanning(fetchFn: typeof fetch = (...a) => fetch(...a)) {
  const [plan, setPlan] = useState<PlanningState | null>(null);
  const latest = useRef<PlanningState | null>(null);
  const update = (p: PlanningState | null) => {
    latest.current = p;
    setPlan(p);
  };

  const ask = async (p: PlanningState) => {
    update(p);
    try {
      const res = await fetchFn("/api/clarify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: p.idea, kind: p.kind, answers: answersOf(p), round: p.rounds.length }),
      });
      const data = (await res.json().catch(() => null)) as PlanReply | null;
      if (latest.current !== p) return; // the person started over meanwhile
      update(res.ok && data && typeof data.done === "boolean" ? withReply(p, { done: data.done, questions: Array.isArray(data.questions) ? data.questions : [], summary: typeof data.summary === "string" ? data.summary : "" }) : withFailure(p));
    } catch {
      if (latest.current === p) update(withFailure(p));
    }
  };

  return {
    plan,
    start: (idea: string, kind: BuildKind) => void ask(startPlan(idea, kind)),
    answer: (qid: string, text: string) => latest.current && update(withAnswer(latest.current, qid, text)),
    send: () => latest.current && latest.current.status === "waiting" && void ask(withSent(latest.current)),
    reset: () => update(null),
  };
}
