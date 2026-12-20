import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { TOKEN_RE } from "@/lib/gateway-validate";

// TRIAL GATEWAY. An exported website runs with a short-lived token instead of real provider keys.
// The real keys (GEMINI_API_KEY, GATEWAY_RESEND_API_KEY, GATEWAY_STRIPE_TEST_KEY) stay in the Build_Core server's
// environment. Every token has an expiry, a small quota per service and can be revoked. Calls are made by the site's
// SERVER, never by a browser, so the token is never shown to visitors.

export type Service = "ai" | "email" | "payments";
const FIELD = { ai: "aiUsed", email: "emailUsed", payments: "paymentsUsed" } as const;

const num = (name: string, def: number, min: number, max: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : def;
};

export const gatewayLimits = () => ({
  ttlHours: num("GATEWAY_TTL_HOURS", 168, 1, 720), // 7 days
  ai: num("GATEWAY_AI_CALLS", 50, 0, 1000),
  email: num("GATEWAY_EMAIL_SENDS", 15, 0, 200),
  payments: num("GATEWAY_PAYMENT_SESSIONS", 20, 0, 200),
});

export const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

export function newGatewayToken() {
  const token = "bcg_" + randomBytes(32).toString("hex");
  return { token, hash: sha256(token) };
}

/** The public address of this Build_Core server (what an exported site must call). */
export function publicOrigin(req: Request): string {
  const fixed = (process.env.GATEWAY_PUBLIC_URL || process.env.AUTH_URL || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\//.test(fixed)) return fixed;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || (host && /^(localhost|127\.)/.test(host) ? "http" : "https");
  return host ? proto + "://" + host : new URL(req.url).origin;
}

export function buildTrialEnv(opts: { token: string; origin: string; expiresAt: Date }) {
  const l = gatewayLimits();
  return [
    "# Build_Core TRIAL environment. Temporary: it stops working on " + opts.expiresAt.toISOString().slice(0, 10) + ".",
    "# Keep this file private (it is already in .gitignore). Add DATABASE_URL, or use docker compose.",
    'SESSION_SECRET="' + randomBytes(36).toString("hex") + '"',
    'BUILD_CORE_GATEWAY_URL="' + opts.origin + '/api/gateway/v1"',
    'BUILD_CORE_GATEWAY_TOKEN="' + opts.token + '"',
    "# Trial limits: " + l.ai + " AI calls, " + l.email + " emails (only to your own Build_Core email), " + l.payments + " Stripe TEST checkouts.",
    "# For production remove the gateway lines and set RESEND_API_KEY + MAIL_FROM, STRIPE_SECRET_KEY, GEMINI_API_KEY instead.",
    "",
  ].join("\n");
}

/**
 * A new trial token for one build (`tag` is the build id, or "deploy:<build id>" for a deployed site, so exporting a ZIP does
 * not switch off the live site's trial services and the other way round). The earlier token with the same tag is revoked.
 * null when the person already has too many active trial tokens.
 */
export async function issueTrialToken(userId: string, tag: string): Promise<{ token: string; expiresAt: Date } | null> {
  const now = new Date();
  const active = await db.gatewayToken.count({ where: { userId, revokedAt: null, expiresAt: { gt: now } } });
  if (active >= 20) return null;
  await db.gatewayToken.updateMany({ where: { userId, historyId: tag, revokedAt: null }, data: { revokedAt: now } });
  const { token, hash } = newGatewayToken();
  const expiresAt = new Date(now.getTime() + gatewayLimits().ttlHours * 3_600_000);
  await db.gatewayToken.create({ data: { userId, historyId: tag, tokenHash: hash, expiresAt } });
  return { token, expiresAt };
}

// ---- burst limit per token (in memory, per instance) -----------------------------------------------------------
const bursts = new Map<string, { n: number; reset: number }>();
function burstOk(id: string): boolean {
  const now = Date.now();
  const b = bursts.get(id);
  if (!b || b.reset <= now) {
    bursts.set(id, { n: 1, reset: now + 10_000 });
    if (bursts.size > 5000) for (const [k, v] of bursts) if (v.reset <= now) bursts.delete(k);
    return true;
  }
  b.n += 1;
  return b.n <= 20;
}

const fail = (status: number, error: string) =>
  ({ ok: false as const, res: NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } }) });

/** Checks the bearer token, its expiry, the owner and the quota (counted atomically). */
export async function authorizeGateway(req: Request, service: Service) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
  if (!m || !TOKEN_RE.test(m[1])) return fail(401, "Missing or invalid gateway token.");
  const row = await db.gatewayToken.findUnique({ where: { tokenHash: sha256(m[1]) } });
  if (!row || row.revokedAt) return fail(401, "This gateway token is not valid.");
  if (row.expiresAt.getTime() <= Date.now()) {
    return fail(401, "This trial token has expired. Export the project again for a new one, or add your own provider keys.");
  }
  if (!burstOk(row.id)) return fail(429, "Too many requests. Slow down.");
  const owner = await db.user.findUnique({ where: { id: row.userId }, select: { email: true, blockedAt: true } });
  if (!owner || owner.blockedAt) return fail(403, "The owner of this trial token cannot use the gateway.");
  const limit = gatewayLimits()[service];
  const field = FIELD[service];
  const used = await db.gatewayToken.updateMany({
    where: { id: row.id, [field]: { lt: limit } } as any,
    data: { [field]: { increment: 1 } } as any,
  });
  if (!used.count) return fail(429, "The trial limit for this service is used up (" + limit + "). Add your own provider key to continue.");
  return { ok: true as const, tokenId: row.id, ownerEmail: owner.email, service };
}

/** A call that failed on OUR side (provider down) does not cost the site its quota. */
export async function refundGateway(tokenId: string, service: Service) {
  const field = FIELD[service];
  await db.gatewayToken
    .updateMany({ where: { id: tokenId, [field]: { gt: 0 } } as any, data: { [field]: { decrement: 1 } } as any })
    .catch(() => null);
}

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export const notConfigured = (what: string) => json({ error: what + " is not available on this Build_Core server right now." }, 503);

export async function readJson(req: Request): Promise<unknown> {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > 20_000) return null;
  return req.json().catch(() => null);
}
