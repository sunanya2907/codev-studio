import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { auth } from "@/auth";
import { logActivity } from "@/lib/activity";
import { VOICE_SECONDS_PER_TOKEN } from "@/lib/plans";
import { getBillingState } from "@/lib/tokens";
import { chargeElapsed, endVoiceSession, startVoiceSession } from "@/lib/voice";
import { consentMissing } from "@/lib/consent-guard";

export async function POST(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    const noConsent = await consentMissing(userId); // the current terms + privacy notice (lib/consent.ts)
    if (noConsent) return noConsent;
    const lim = await rateLimit(`voice:user:${userId}`, LIMITS.voicePerUser);
    if (!lim.ok) return tooManyRequests(lim);

    let body: { action?: unknown; sessionId?: unknown };
    try {
      body = await readJsonBody(req);
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";

    if (body.action === "start") {
      await getBillingState(userId); // applies the monthly token refill if due
      const started = await startVoiceSession(userId);
      if (!started.ok) {
        return NextResponse.json(
          {
            error: `Voice needs 1 token (= ${VOICE_SECONDS_PER_TOKEN / 60} minutes of talking). You have no tokens left. Buy extra tokens or upgrade your plan.`,
            code: "OUT_OF_TOKENS",
          },
          { status: 402 }
        );
      }
      await logActivity(userId, "VOICE", "Voice builder session started");
      return NextResponse.json({ ...started, secondsPerToken: VOICE_SECONDS_PER_TOKEN });
    }

    if (body.action === "tick") {
      const r = await chargeElapsed(userId, sessionId);
      return NextResponse.json(r);
    }

    if (body.action === "end") {
      const remainingSeconds = await endVoiceSession(userId, sessionId);
      return NextResponse.json({ state: "ended", remainingSeconds });
    }

    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  } catch (err) {
    void reportError(err, { source: "server", route: "/api/voice/session" }); // shown on /admin/debug
    console.error("VOICE SESSION ERROR:", err);
    return NextResponse.json({ error: "Voice request failed. Please try again." }, { status: 500 });
  }
}
