// The planning chat (replaces the old "3 quick questions" and the Advanced Build): before any code is written, Agent 1 asks the
// person about everything that is still unclear, round after round, until nothing important is left (or the person clicks
// "Build now"). Asking is free; tokens are charged only when the build starts. Pure functions, used by /api/clarify and the
// builder (app/orchestrate/editor/PlanningChat.tsx), so both sides agree on the limits and on what the build receives.
import type { BuildKind } from "@/lib/app-mode";
import { exactScope, pickIndustry, usualPages } from "@/lib/industries";

/** Hidden safety cap: after this many rounds Agent 1 stops asking (each round is a paid AI call; the person can build any time). */
export const PLANNING_MAX_ROUNDS = 8;
/** New questions per round, at most. */
export const PLANNING_MAX_QUESTIONS = 5;
export const PLANNING_QUESTION_CHARS = 220;
export const PLANNING_OPTION_CHARS = 80;
export const PLANNING_ANSWER_CHARS = 600;
/** What a "Decide for me" (or an unanswered question) says to the agents. */
export const DECIDE_FOR_ME = "You decide (choose what fits this idea best).";

export type PlanQuestion = { id: string; question: string; options: string[] };
export type PlanAnswer = { question: string; answer: string };
export type PlanReply = { done: boolean; questions: PlanQuestion[]; summary: string };

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

/** The answers as the request carries them: only real pairs, cut to size, at most every round's questions. */
export function cleanAnswers(raw: unknown): PlanAnswer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((a) => ({ question: clip((a as PlanAnswer)?.question, PLANNING_QUESTION_CHARS), answer: clip((a as PlanAnswer)?.answer, PLANNING_ANSWER_CHARS) }))
    .filter((a) => a.question && a.answer)
    .slice(0, PLANNING_MAX_ROUNDS * PLANNING_MAX_QUESTIONS);
}

/** Agent 1's instruction for one round. */
export function planningPrompt(idea: string, answers: readonly PlanAnswer[], round: number, kind: BuildKind): string {
  const what = kind === "app" ? "MOBILE APP (installed on the phone's home screen, with a bottom tab bar; say \"app\" and \"screens\", not \"website\" and \"pages\")" : "website or web app";
  const known = answers.length ? answers.map((a, i) => `${i + 1}. ${a.question}\n   Answer: ${a.answer}`).join("\n") : "(none yet)";
  return `You are Agent 1, the planner of a team of AI agents that will build this ${what} as a complete full-stack project (pages, API, database, admin). Before anyone writes code, you make sure nothing important is unclear. You may ask as many rounds of questions as you need; this is round ${round + 1}.

Idea: """${idea}"""

Answers so far (the person's own words; "${DECIDE_FOR_ME}" means you choose):
${known}

Decide what is STILL unclear and would change what gets built: the pages or screens, who uses it and their roles, what the admin manages, the main flow step by step, what data is stored, payments and business rules, notifications, sign-in, the look.
- If everything important is clear (or the person left the rest to you), you are done.
- Otherwise ask up to ${PLANNING_MAX_QUESTIONS} NEW questions, the most important first. Never ask again about something already answered. In round 1 ask at least 2 questions unless the idea already answers everything.
- Each question is short and specific to THIS idea (use its own words, e.g. "customers" and "cakes", not "users" and "items"), with 3 or 4 suggested answers of at most 8 words each.
- Never ask about the price of this service, hosting or technology. Same language as the idea.
Answer with ONLY valid JSON, no markdown, in one of these two shapes:
{"done":false,"questions":[{"question":"...","options":["...","...","..."]}]}
{"done":true,"summary":"One or two sentences: what will be built."}`;
}

/** Agent 1's answer, checked and cut to size. A "not done" answer without usable questions counts as done. */
export function parsePlanReply(text: string, round: number): PlanReply {
  const json = text.replace(/```json|```/g, "").trim();
  const parsed = JSON.parse(json.slice(json.indexOf("{"), json.lastIndexOf("}") + 1)) as { done?: unknown; questions?: unknown; summary?: unknown };
  const questions: PlanQuestion[] = (Array.isArray(parsed.questions) ? parsed.questions : [])
    .map((q) => q as { question?: unknown; options?: unknown })
    .filter((q) => clip(q?.question, PLANNING_QUESTION_CHARS))
    .slice(0, PLANNING_MAX_QUESTIONS)
    .map((q, i) => ({
      id: `r${round + 1}q${i + 1}`,
      question: clip(q.question, PLANNING_QUESTION_CHARS),
      options: (Array.isArray(q.options) ? q.options : []).map((o) => clip(o, PLANNING_OPTION_CHARS)).filter(Boolean).slice(0, 4),
    }));
  const done = parsed.done === true || questions.length === 0;
  return { done, questions: done ? [] : questions, summary: clip(parsed.summary, 400) };
}

/** The answer to the scope question that keeps a template's usual extras out (lib/industries.ts EXACT_SCOPE matches it). */
export const ONLY_WHAT_I_LISTED = "Only what I listed";
/**
 * Round 1, asked by code (not left to the AI): when the idea matches a template (a shop, a school, a clinic ...) and does not
 * already say "only these pages", should the template's usual pages be added? Nobody gets a dozen extra pages by surprise.
 */
export function scopeQuestion(idea: string): PlanQuestion | null {
  if (exactScope(idea)) return null;
  const industry = pickIndustry(idea);
  const pages = industry ? usualPages(industry) : "";
  if (!industry || !pages) return null;
  return {
    id: "r1scope",
    question: `Should Build Core also add what a ${industry.title.toLowerCase()} site usually has (${pages}), or build only what you listed?`,
    options: [ONLY_WHAT_I_LISTED, "Add the usual pages too"],
  };
}

/** What the build receives: the idea, then every answer of the planning chat. */
export function planningBuildPrompt(idea: string, answers: readonly PlanAnswer[]): string {
  const real = answers.filter((a) => a.question.trim() && a.answer.trim());
  if (!real.length) return idea.trim();
  const lines = real.map((a, i) => `${i + 1}. ${a.question.trim()}\n   Answer: ${a.answer.trim()}`).join("\n");
  return `${idea.trim()}\n\nPLANNING ANSWERS (the person answered Agent 1's questions before the build; build every page, role and rule they describe; where they wrote "${DECIDE_FOR_ME}", choose what fits the idea best):\n${lines}`;
}
