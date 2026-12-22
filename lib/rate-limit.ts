// Rate limits that hold across every server instance (the in-memory limit in proxy.ts is per instance only). Fixed windows,
// one row per key in the RateLimit table, counted atomically. Used where a request costs money or can be abused: password
// login and sign-up, free AI calls, voice, tester codes, checkout, deploy, GitHub push.
//
// If the database cannot be reached the request is allowed (fail open): every one of these routes needs the database anyway,
// so an outage cannot be used to get around the limit.
import { clientIpFrom } from "@/lib/client-ip";
import { db } from "@/lib/db";

export type Limit = { max: number; windowMs: number };
export type LimitResult = { ok: boolean; count: number; retryAfterSec: number };

export interface LimitStore {
  /** adds 1 to the key's count in its current window (opening a new window when the old one is over); returns count + reset */
  hit(key: string, windowMs: number, now: Date): Promise<{ count: number; resetAt: Date }>;
}

/** The studio database (model RateLimit). */
export const dbLimitStore: LimitStore = {
  async hit(key, windowMs, now) {
    const resetAt = new Date(now.getTime() + windowMs);
    // 1) still inside the window: count up
    const up = await db.rateLimit.updateMany({ where: { key, resetAt: { gt: now } }, data: { count: { increment: 1 } } });
    if (up.count === 0) {
      // 2) no row, or the window is over: start a new one (two requests at once: one creates, the other counts up)
      try {
        await db.rateLimit.upsert({ where: { key }, create: { key, count: 1, resetAt }, update: { count: 1, resetAt } });
      } catch {
        await db.rateLimit.updateMany({ where: { key }, data: { count: { increment: 1 } } });
      }
    }
    const row = await db.rateLimit.findUnique({ where: { key } });
    return { count: row?.count ?? 1, resetAt: row?.resetAt ?? resetAt };
  },
};

/** In memory, for tests. */
export function memoryLimitStore(): LimitStore & { rows: Map<string, { count: number; resetAt: Date }> } {
  const rows = new Map<string, { count: number; resetAt: Date }>();
  return {
    rows,
    async hit(key, windowMs, now) {
      const r = rows.get(key);
      if (!r || r.resetAt <= now) {
        const fresh = { count: 1, resetAt: new Date(now.getTime() + windowMs) };
        rows.set(key, fresh);
        return fresh;
      }
      r.count++;
      return r;
    },
  };
}

let store: LimitStore = dbLimitStore;
/** Tests use an in-memory store. */
export const setLimitStore = (s: LimitStore) => (store = s);

/** Counts this request against `key`; ok = false once more than `max` requests came in this window. Never throws. */
export async function rateLimit(key: string, limit: Limit, now = new Date()): Promise<LimitResult> {
  try {
    const { count, resetAt } = await store.hit(key.slice(0, 190), limit.windowMs, now);
    return { ok: count <= limit.max, count, retryAfterSec: Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000)) };
  } catch (e) {
    console.error("RATE LIMIT STORE FAILED:", e instanceof Error ? e.message : e);
    return { ok: true, count: 0, retryAfterSec: 0 };
  }
}

/** Several limits at once (for example per person AND per IP address): the first one that is over wins. */
export async function rateLimitAll(checks: [string, Limit][], now = new Date()): Promise<LimitResult> {
  let last: LimitResult = { ok: true, count: 0, retryAfterSec: 0 };
  for (const [key, limit] of checks) {
    last = await rateLimit(key, limit, now);
    if (!last.ok) return last;
  }
  return last;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
/** The studio's limits, in one place. */
export const LIMITS = {
  loginPerEmail: { max: 10, windowMs: 15 * MIN },
  loginPerIp: { max: 40, windowMs: 15 * MIN },
  signupPerIp: { max: 5, windowMs: HOUR },
  freeAiPerUser: { max: 40, windowMs: HOUR }, // questions, prompt improvement: no tokens are charged
  voicePerUser: { max: 120, windowMs: HOUR },
  testerRedeemPerUser: { max: 10, windowMs: HOUR },
  testerRedeemPerIp: { max: 30, windowMs: HOUR },
  checkoutPerUser: { max: 20, windowMs: HOUR },
  exportPerUser: { max: 30, windowMs: HOUR }, // GitHub push, deploy, deploy kit, trial keys
  buildPerUser: { max: 60, windowMs: HOUR }, // builds and customizations (they also cost tokens)
} satisfies Record<string, Limit>;

/** Password sign-in (lib/auth.ts): limited per email (guessing one password) and per address (trying many emails). */
export function loginAllowed(email: string, ip: string, now = new Date()): Promise<LimitResult> {
  return rateLimitAll([
    [`login:email:${email.toLowerCase()}`, LIMITS.loginPerEmail],
    [`login:ip:${ip}`, LIMITS.loginPerIp],
  ], now);
}

/** A new account (each one gets free tokens): a few per address and hour. */
export function signupAllowed(ip: string, now = new Date()): Promise<LimitResult> {
  return rateLimit(`signup:ip:${ip}`, LIMITS.signupPerIp, now);
}

export function tooManyRequests(r: LimitResult): Response {
  return new Response(JSON.stringify({ error: `Too many requests. Please try again in ${r.retryAfterSec >= 120 ? Math.ceil(r.retryAfterSec / 60) + " minutes" : r.retryAfterSec + " seconds"}.`, code: "RATE_LIMITED" }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": String(r.retryAfterSec), "Cache-Control": "no-store" },
  });
}

/** The caller's IP address as the host reports it (lib/client-ip.ts: the first entry on Vercel, the one Google added on Cloud Run). */
export function clientIpOf(headers: Headers): string {
  return clientIpFrom(headers).slice(0, 64);
}

/** Deletes finished windows (each /api/debug/run cron call does this). */
export async function pruneRateLimits(now = new Date()): Promise<number> {
  const r = await db.rateLimit.deleteMany({ where: { resetAt: { lt: now } } });
  return r.count;
}
