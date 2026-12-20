import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { setSessionCookie } from "@/lib/session";
import { clientIp, hashPassword, newToken, rateLimit } from "@/lib/security";
import { STATE_COOKIE, callbackUrl, openState, publicOrigin, readCookie, sameToken, verifyGoogleIdToken } from "@/lib/google-oauth";

// Step 2 of "Continue with Google": Google sends the person back with a code. We check our one-time state, exchange the code
// (with the PKCE verifier) for Google's ID token, verify it, then sign the person in:
//   - an account already linked to this Google account -> that account
//   - an account with the same (Google-verified) email -> it gets linked
//   - otherwise a new account (with a random password nobody knows; "Forgot password" can set one later)
// Blocked accounts are refused. Written by Build_Core, not by the AI.
export async function GET(req: Request) {
  const origin = publicOrigin(req);
  const fail = (code: string) => {
    const res = NextResponse.redirect(new URL("/login?error=" + code, origin));
    res.cookies.set({ name: STATE_COOKIE, value: "", path: "/api/auth/google", maxAge: 0 });
    return res;
  };
  try {
    const rl = rateLimit("google-back:" + clientIp(req), 30, 10 * 60 * 1000);
    if (!rl.ok) return fail("google_busy");
    const url = new URL(req.url);
    if (url.searchParams.get("error")) return fail("google_cancelled");
    const secret = process.env.SESSION_SECRET || "";
    const clientId = process.env.GOOGLE_CLIENT_ID || "";
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
    if (!secret || !clientId || !clientSecret) return fail("google_unavailable");
    const saved = openState(readCookie(req, STATE_COOKIE), secret);
    const code = url.searchParams.get("code");
    if (!saved || !code || code.length > 2048 || !sameToken(url.searchParams.get("state"), saved.state)) return fail("google_state");

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: callbackUrl(req), grant_type: "authorization_code", code_verifier: saved.verifier }),
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    }).catch(() => null);
    const token = tokenRes && tokenRes.ok ? await tokenRes.json().catch(() => null) : null;
    const profile = typeof token?.id_token === "string" ? await verifyGoogleIdToken(token.id_token, clientId, saved.nonce) : null;
    if (!profile) return fail("google_failed");

    const users = (db as any).user;
    let user = await users.findFirst({ where: { googleId: profile.sub }, select: { id: true, blockedAt: true } });
    if (!user) {
      const byEmail = await users.findUnique({ where: { email: profile.email }, select: { id: true, blockedAt: true, googleId: true } });
      if (byEmail) {
        if (byEmail.googleId && byEmail.googleId !== profile.sub) return fail("google_other_account");
        if (!byEmail.blockedAt) await users.update({ where: { id: byEmail.id }, data: { googleId: profile.sub } });
        user = byEmail;
      } else {
        user = await users.create({
          data: { email: profile.email, name: profile.name || profile.email.split("@")[0], passwordHash: await hashPassword(newToken()), googleId: profile.sub },
          select: { id: true, blockedAt: true },
        });
      }
    }
    if (!user || user.blockedAt) return fail("google_blocked");
    const res = NextResponse.redirect(new URL(saved.next, origin));
    res.cookies.set({ name: STATE_COOKIE, value: "", path: "/api/auth/google", maxAge: 0 });
    return await setSessionCookie(res, user.id);
  } catch (e) {
    console.error("GOOGLE LOGIN ERROR:", e);
    return fail("google_failed");
  }
}
