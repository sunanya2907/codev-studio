import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { isDebugAdmin } from "@/lib/debug-agent";
import { breakerStatus, pingEntry, routingChain, routingWarnings } from "@/lib/ai";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * AI health check. Open /api/health/ai while signed in as an admin (ADMIN_EMAILS).
 * It sends a tiny request to EVERY model of the chain (Gemini models, then Claude and GPT when their keys are set) and
 * shows for each one: does it exist, does the key work, is there quota left, and how fast it answers.
 * Optional: ?agent=frontend checks the chain of that agent (AI_ROUTING).
 */
export async function GET(req: Request) {
  const session = await auth();
  if (!isDebugAdmin(session?.user?.email)) {
    return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  }
  const agent = new URL(req.url).searchParams.get("agent")?.slice(0, 40) || undefined;
  const chain = routingChain(agent);
  if (!chain.length) {
    return NextResponse.json({ ok: false, error: "No AI provider is configured. Set GEMINI_API_KEY, ANTHROPIC_API_KEY, or OPENAI_API_KEY + OPENAI_MODEL." }, { status: 500 });
  }

  const results = await Promise.all(chain.map((entry) => pingEntry(entry)));

  return NextResponse.json({
    ok: results.some((r) => r.ok),
    note: "ok=true for at least one model means builds can run. kind=auth: key or permission problem; quota: rate limit or quota used up; bad_request: the model name does not exist.",
    agent: agent ?? "default",
    primaryModel: `${chain[0].provider}:${chain[0].model}`,
    results,
    circuitBreaker: breakerStatus(),
    routingWarnings: routingWarnings(),
  });
}
