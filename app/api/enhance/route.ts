import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { auth } from "@/auth";
import { AiNotConfiguredError, aiConfigured, generateText } from "@/lib/ai";
import { logActivity } from "@/lib/activity";
import { consentMissing } from "@/lib/consent-guard";
import { ENHANCED_MAX_CHARS, IDEA_MAX_CHARS } from "@/lib/prompt-limits";

export const maxDuration = 60;

const MAX_IN = IDEA_MAX_CHARS;
const MAX_OUT = ENHANCED_MAX_CHARS; // a fuller version of the idea (the editor's box has no visible limit, lib/prompt-limits.ts)

const buildPrompt = (idea: string) => `Rewrite the website idea below into ONE clearer, richer request that a developer can build from.

Idea: """${idea}"""

Rules:
- Keep the person's original intent; do not invent a different product.
- Add the useful details that are missing: who it is for, the 4 to 6 key features, the pages, and the look and feel.
- Write it as the person's own request ("Build a ..."), in the same language as the idea.
- Maximum ${MAX_OUT - 40} characters. Plain text only: no markdown, no lists, no quotes, no preamble.`;

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    }
    const noConsent = await consentMissing(session.user.id); // the current terms + privacy notice (lib/consent.ts)
    if (noConsent) return noConsent;
    const lim = await rateLimit(`ai:user:${session.user.id}`, LIMITS.freeAiPerUser);
    if (!lim.ok) return tooManyRequests(lim);

    let body: { prompt?: unknown };
    try {
      body = await readJsonBody(req);
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return NextResponse.json({ error: "Type your idea first." }, { status: 400 });
    if (prompt.length > MAX_IN) {
      return NextResponse.json({ error: `Prompt is too long (max ${MAX_IN} characters).` }, { status: 400 });
    }
    if (!aiConfigured()) throw new AiNotConfiguredError();

    await logActivity(session.user.id, "ENHANCE", prompt);
    // Free: enhancing the idea does not use a token, only the build does.
    const r = await generateText(buildPrompt(prompt), { deadline: Date.now() + 40_000, attemptTimeoutMs: 30_000, meta: { userId: session.user.id, purpose: "enhance" } });
    const text = r.text
      .replace(/```[a-z]*|```/g, "")
      .replace(/[*_#`>]/g, "")
      .replace(/^["'\s]+|["'\s]+$/g, "")
      .replace(/\s+/g, " ")
      .slice(0, MAX_OUT)
      .trim();
    if (!text) throw new Error("Empty");
    return NextResponse.json({ prompt: text });
  } catch (err) {
    void reportError(err, { source: "server", route: "/api/enhance" }); // shown on /admin/debug
    return NextResponse.json({ error: "Could not enhance the prompt. Please try again." }, { status: 500 });
  }
}