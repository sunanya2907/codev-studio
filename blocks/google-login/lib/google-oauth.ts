// "Continue with Google": the OAuth 2.0 authorization-code flow with PKCE, a signed one-time state and Google's ID token
// verified against Google's published keys. Written by Build_Core, not by the AI.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export const STATE_COOKIE = "g_oauth";
export const STATE_MAX_AGE = 600; // seconds: the person has 10 minutes to finish signing in at Google

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

const b64url = (b: Buffer) => b.toString("base64url");
export const randomToken = (bytes = 32) => b64url(randomBytes(bytes));

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(32);
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

export function publicOrigin(req: Request): string {
  const env = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^\s/]+$/.test(env) ? env : new URL(req.url).origin;
}
export const callbackUrl = (req: Request) => publicOrigin(req) + "/api/auth/google/callback";

export function googleAuthUrl(o: { clientId: string; redirectUri: string; state: string; challenge: string; nonce: string }): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: o.state,
    nonce: o.nonce,
    code_challenge: o.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + q.toString();
}

export type OAuthState = { state: string; verifier: string; nonce: string; next: string; exp: number };

const sign = (data: string, secret: string) => createHmac("sha256", secret).update(data).digest("base64url");

/** The state kept in an httpOnly cookie between "go to Google" and "back from Google", signed so it cannot be changed. */
export function sealState(s: OAuthState, secret: string): string {
  const body = b64url(Buffer.from(JSON.stringify(s), "utf8"));
  return body + "." + sign(body, secret);
}

export function openState(value: string | null | undefined, secret: string, nowSec = Math.floor(Date.now() / 1000)): OAuthState | null {
  if (!value || !secret) return null;
  const i = value.lastIndexOf(".");
  if (i <= 0) return null;
  const body = value.slice(0, i);
  const a = Buffer.from(value.slice(i + 1));
  const b = Buffer.from(sign(body, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthState;
    if (typeof s.state !== "string" || typeof s.verifier !== "string" || typeof s.nonce !== "string" || typeof s.next !== "string" || typeof s.exp !== "number") return null;
    return s.exp >= nowSec ? s : null;
  } catch {
    return null;
  }
}

export function sameToken(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

let googleKeys: JWTVerifyGetKey | null = null;
const keys = () => (googleKeys ??= createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs")));
/** Replaces Google's published keys (automated tests sign their own tokens); null goes back to Google's. */
export function setGoogleKeys(getKey: JWTVerifyGetKey | null) {
  googleKeys = getKey;
}

export type GoogleProfile = { sub: string; email: string; name: string | null };

/** Checks Google's ID token: Google's signature, issued for THIS site, not expired, our nonce, and a verified email. */
export async function verifyGoogleIdToken(idToken: string, clientId: string, nonce: string, getKey?: JWTVerifyGetKey): Promise<GoogleProfile | null> {
  try {
    const { payload } = await jwtVerify(idToken, getKey ?? keys(), { issuer: ["https://accounts.google.com", "accounts.google.com"], audience: clientId, clockTolerance: 60 });
    if (payload.nonce !== nonce) return null;
    if (payload.email_verified !== true && payload.email_verified !== "true") return null;
    if (typeof payload.sub !== "string" || typeof payload.email !== "string") return null;
    const email = payload.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return null;
    const name = typeof payload.name === "string" ? payload.name.slice(0, 100) : null;
    return { sub: payload.sub, email, name };
  } catch {
    return null;
  }
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
