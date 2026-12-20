import { NextResponse } from "next/server";
import { clientIp, rateLimit, safeRedirect } from "@/lib/security";
import { STATE_COOKIE, STATE_MAX_AGE, callbackUrl, googleAuthUrl, googleConfigured, pkcePair, publicOrigin, randomToken, sealState } from "@/lib/google-oauth";

// Step 1 of "Continue with Google": remember a one-time state (signed, httpOnly cookie) and send the person to Google.
// Written by Build_Core, not by the AI.
export async function GET(req: Request) {
  const origin = publicOrigin(req);
  const rl = rateLimit("google-start:" + clientIp(req), 20, 10 * 60 * 1000);
  if (!rl.ok || !googleConfigured() || !process.env.SESSION_SECRET) {
    return NextResponse.redirect(new URL("/login?error=" + (rl.ok ? "google_unavailable" : "google_busy"), origin));
  }
  const next = safeRedirect(new URL(req.url).searchParams.get("next"), "/dashboard");
  const { verifier, challenge } = pkcePair();
  const state = randomToken(24);
  const nonce = randomToken(24);
  const res = NextResponse.redirect(googleAuthUrl({ clientId: String(process.env.GOOGLE_CLIENT_ID), redirectUri: callbackUrl(req), state, challenge, nonce }));
  res.cookies.set({
    name: STATE_COOKIE,
    value: sealState({ state, verifier, nonce, next, exp: Math.floor(Date.now() / 1000) + STATE_MAX_AGE }, String(process.env.SESSION_SECRET)),
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax", // sent when Google sends the person back (a top-level GET), never on other sites' requests
    path: "/api/auth/google",
    maxAge: STATE_MAX_AGE,
  });
  return res;
}
