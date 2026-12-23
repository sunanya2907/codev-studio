import { NextResponse } from "next/server";
import { IDEA_MAX_CHARS } from "@/lib/prompt-limits";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { auth } from "@/auth";
import { AiNotConfiguredError, aiConfigured, generateText } from "@/lib/ai";
import { logActivity } from "@/lib/activity";
import { consentMissing } from "@/lib/consent-guard";
import { parseBuildKind } from "@/lib/app-mode";
import { cleanAnswers, parsePlanReply, planningPrompt, PLANNING_MAX_QUESTIONS, PLANNING_MAX_ROUNDS, scopeQuestion, type PlanReply } from "@/lib/planning";

export const maxDuration = 60;

const MAX_PROMPT = IDEA_MAX_CHARS; // lib/prompt-limits.ts

// One round of the planning chat (lib/planning.ts): Agent 1 reads the idea and every answer so far, and either asks up to 5 new
// questions or says it has everything it needs. The builder calls this again after each round of answers. Free (no tokens).
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    }
    const noConsent = await consentMissing(session.user.id); // the current terms + privacy notice (lib/consent.ts)
    if (noConsent) return noConsent;
    // asking the questions is free: limited per person (each call is an AI call Build_Core pays for)
    const lim = await rateLimit(`ai:user:${session.user.id}`, LIMITS.freeAiPerUser);
    if (!lim.ok) return tooManyRequests(lim);

    let body: { prompt?: unknown; kind?: unknown; answers?: unknown; round?: unknown };
    try {
      body = await readJsonBody(req);
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return NextResponse.json({ error: "Describe your idea first." }, { status: 400 });
    if (prompt.length > MAX_PROMPT) {
      return NextResponse.json({ error: `Prompt is too long (max ${MAX_PROMPT} characters).` }, { status: 400 });
    }
    const round = Math.max(0, Math.min(PLANNING_MAX_ROUNDS, Math.floor(Number(body.round)) || 0));
    const answers = cleanAnswers(body.answers);
    // the hidden safety cap: Agent 1 stops asking (each round is an AI call Build_Core pays for); the person builds now
    if (round >= PLANNING_MAX_ROUNDS) return NextResponse.json({ done: true, questions: [], summary: "" } satisfies PlanReply);
    if (!aiConfigured()) throw new AiNotConfiguredError();

    await logActivity(session.user.id, "QUESTIONS", `[round ${round + 1}] ${prompt}`);
    // an App build (lib/app-mode.ts): the questions are about a phone app (its screens and tabs), not a website
    const r = await generateText(planningPrompt(prompt, answers, round, parseBuildKind(body.kind)), {
      meta: { userId: session.user.id, purpose: "questions" },
      deadline: Date.now() + 45_000,
      attemptTimeoutMs: 35_000,
    });
    const reply = parsePlanReply(r.text, round);
    // round 1: the scope question (asked by code) comes first, even when Agent 1 had nothing else to ask
    const scope = round === 0 ? scopeQuestion(prompt) : null;
    if (scope) return NextResponse.json({ done: false, questions: [scope, ...reply.questions.slice(0, PLANNING_MAX_QUESTIONS - 1)], summary: "" } satisfies PlanReply);
    return NextResponse.json(reply satisfies PlanReply);
  } catch (err) {
    void reportError(err, { source: "server", route: "/api/clarify" }); // shown on /admin/debug
    // The builder then offers to build straight away (the agents decide the open points).
    return NextResponse.json({ error: "Could not prepare questions." }, { status: 500 });
  }
}