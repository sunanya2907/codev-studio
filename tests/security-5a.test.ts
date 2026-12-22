// Phase 5a: the studio's own security fixes. Rate limits (login, sign-up, costly routes), body size limits, the plan-refill
// race in the payment webhooks, gateway token expiry on payments/status, admin fail-closed, and the logout origin check.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE } from "./fixtures/fake-secrets";

const { tables, t, hooks, fakeDb } = vi.hoisted(() => {
  // --- a tiny in-memory database: just what these code paths use (increment/decrement, lt/gt/gte, P2002 on duplicate ids) ---
  type Row = Record<string, any>;
  const tables: Record<string, Row[]> = {};
  const t = (m: string) => (tables[m] ??= []);
  function ok(v: any, c: any): boolean {
    if (c instanceof Date) return v instanceof Date && v.getTime() === c.getTime();
    if (c && typeof c === "object") {
      if ("lt" in c && !(v < c.lt)) return false;
      if ("gt" in c && !(v > c.gt)) return false;
      if ("gte" in c && !(v >= c.gte)) return false;
      return true;
    }
    return v === c;
  }
  const match = (r: Row, w: Row = {}) => Object.entries(w).every(([k, c]) => ok(r[k], c));
  function apply(r: Row, data: Row) {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === "object" && "increment" in v) r[k] += v.increment;
      else if (v && typeof v === "object" && "decrement" in v) r[k] -= v.decrement;
      else r[k] = v;
    }
  }
  const hooks: { afterUserRead?: () => void } = {};
  function model(m: string) {
    return {
      async create({ data }: { data: Row }) {
        if (data.id && t(m).some((r) => r.id === data.id)) throw Object.assign(new Error("dup"), { code: "P2002" });
        t(m).push({ ...data });
        return { ...data };
      },
      async findUnique({ where }: { where: Row }) {
        const r = t(m).find((x) => match(x, where));
        const out = r ? { ...r } : null;
        if (m === "user") hooks.afterUserRead?.(); // a concurrent request lands right after this read
        return out;
      },
      async findFirst({ where }: { where: Row }) {
        const r = t(m).find((x) => match(x, where));
        const out = r ? { ...r } : null;
        if (m === "user") hooks.afterUserRead?.();
        return out;
      },
      async update({ where, data }: { where: Row; data: Row }) {
        const r = t(m).find((x) => match(x, where));
        if (!r) throw Object.assign(new Error("not found"), { code: "P2025" });
        apply(r, data);
        return { ...r };
      },
      async updateMany({ where, data }: { where: Row; data: Row }) {
        const rows = t(m).filter((x) => match(x, where));
        rows.forEach((r) => apply(r, data));
        return { count: rows.length };
      },
      async upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
        const r = t(m).find((x) => match(x, where));
        if (r) apply(r, update);
        else t(m).push({ ...create });
        return {};
      },
      async deleteMany({ where }: { where: Row }) {
        const before = t(m).length;
        tables[m] = t(m).filter((x) => !match(x, where));
        return { count: before - t(m).length };
      },
    };
  }
  const fakeDb: any = new Proxy(
    {},
    {
      get: (_x, name: string) =>
        name === "$transaction" ? async (fn: (tx: any) => Promise<unknown>) => fn(fakeDb) : name === "then" ? undefined : model(name),
    }
  );
  return { tables, t, hooks, fakeDb };
});
vi.mock("@/lib/db", () => ({ db: fakeDb }));

import {
  LIMITS,
  clientIpOf,
  dbLimitStore,
  loginAllowed,
  memoryLimitStore,
  pruneRateLimits,
  rateLimit,
  rateLimitAll,
  setLimitStore,
  signupAllowed,
  tooManyRequests,
} from "@/lib/rate-limit";
import { BodyTooLargeError, DEFAULT_BODY_LIMIT, bodyLimitFor, readJsonBody, readTextBody } from "@/lib/body-limit";
import { processStripeEvent } from "@/lib/stripe-webhook";
import { grantRazorpayPayment } from "@/lib/razorpay-grant";
import { reserveTokens } from "@/lib/tokens";
import { TIER_TOKENS } from "@/lib/plans";
import { isDebugAdmin } from "@/lib/debug-agent";
import { sameOrigin } from "@/lib/same-origin";
import { sha256 } from "@/lib/gateway";

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  delete hooks.afterUserRead;
  setLimitStore(memoryLimitStore());
});

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min));

describe("rate limits", () => {
  it("allows up to max in a window, refuses the next, and opens a new window afterwards", async () => {
    const lim = { max: 3, windowMs: 60_000 };
    for (let i = 0; i < 3; i++) expect((await rateLimit("k", lim, at(0))).ok).toBe(true);
    const over = await rateLimit("k", lim, at(0));
    expect(over.ok).toBe(false);
    expect(over.retryAfterSec).toBe(60);
    expect((await rateLimit("other", lim, at(0))).ok).toBe(true); // keys are separate
    expect((await rateLimit("k", lim, at(1))).ok).toBe(true); // window over
  });

  it("several limits: the first one that is over refuses the request", async () => {
    const small = { max: 1, windowMs: 60_000 };
    const big = { max: 100, windowMs: 60_000 };
    await rateLimitAll([["a", small], ["b", big]], at(0));
    const r = await rateLimitAll([["a", small], ["b", big]], at(0));
    expect(r.ok).toBe(false);
  });

  it("a broken store lets requests through (the routes need the database anyway)", async () => {
    setLimitStore({ hit: async () => { throw new Error("db down"); } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await rateLimit("k", { max: 0, windowMs: 1000 })).ok).toBe(true);
  });

  it("login: 10 tries per email in 15 minutes, any address; 40 per address across emails", async () => {
    for (let i = 0; i < LIMITS.loginPerEmail.max; i++) expect((await loginAllowed("A@x.com", "ip" + i, at(0))).ok).toBe(true);
    expect((await loginAllowed("a@X.com".toLowerCase(), "ip-new", at(0))).ok).toBe(false); // same email, case ignored
    expect((await loginAllowed("a@x.com", "ip-new", at(16))).ok).toBe(true);

    for (let i = 0; i < LIMITS.loginPerIp.max; i++) expect((await loginAllowed(`u${i}@x.com`, "1.2.3.4", at(30))).ok).toBe(true);
    expect((await loginAllowed("fresh@x.com", "1.2.3.4", at(30))).ok).toBe(false);
  });

  it("sign-up: 5 new accounts per address and hour", async () => {
    for (let i = 0; i < LIMITS.signupPerIp.max; i++) expect((await signupAllowed("5.6.7.8", at(0))).ok).toBe(true);
    expect((await signupAllowed("5.6.7.8", at(10))).ok).toBe(false);
    expect((await signupAllowed("9.9.9.9", at(10))).ok).toBe(true);
    expect((await signupAllowed("5.6.7.8", at(61))).ok).toBe(true);
  });

  it("429 answer carries Retry-After and a readable message", async () => {
    const res = tooManyRequests({ ok: false, count: 9, retryAfterSec: 600 });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("600");
    expect((await res.json()).error).toMatch(/10 minutes/);
  });

  it("client address is the first x-forwarded-for entry", () => {
    expect(clientIpOf(new Headers({ "x-forwarded-for": "1.1.1.1, 10.0.0.1" }))).toBe("1.1.1.1");
    expect(clientIpOf(new Headers({ "x-real-ip": "2.2.2.2" }))).toBe("2.2.2.2");
    expect(clientIpOf(new Headers())).toBe("unknown");
  });

  it("the database store counts in one window, starts a new one when it is over, and prunes old rows", async () => {
    setLimitStore(dbLimitStore);
    const lim = { max: 2, windowMs: 60_000 };
    expect((await rateLimit("db:k", lim, at(0))).count).toBe(1);
    expect((await rateLimit("db:k", lim, at(0))).count).toBe(2);
    expect((await rateLimit("db:k", lim, at(0))).ok).toBe(false);
    expect((await rateLimit("db:k", lim, at(2))).count).toBe(1);
    expect(t("rateLimit")).toHaveLength(1);
    expect(await pruneRateLimits(at(10))).toBe(1);
  });

  it("every costly route checks a limit", async () => {
    const { readFileSync } = await import("node:fs");
    const routes = [
      "clarify", "enhance", "voice/session", "voice/turn", "tester/redeem", "razorpay/order", "stripe/checkout",
      "github/push", "gateway/issue", "orchestrate", "deploy", "deploy/kit", "deploy/domain",
    ];
    for (const r of routes) {
      const src = readFileSync(`app/api/${r}/route.ts`, "utf8");
      expect(src, r).toMatch(/rateLimit(All)?\(/);
      expect(src, r).toMatch(/tooManyRequests\(/);
    }
    const auth = readFileSync("lib/auth.ts", "utf8");
    expect(auth).toMatch(/loginAllowed\(/);
    expect(auth).toMatch(/signupAllowed\(/);
  });
});

describe("request body size", () => {
  const streamed = (bytes: number) =>
    new Request("http://x/api/clarify", {
      method: "POST",
      body: new ReadableStream({
        start(c) {
          for (let sent = 0; sent < bytes; sent += 1000) c.enqueue(new TextEncoder().encode("a".repeat(Math.min(1000, bytes - sent))));
          c.close();
        },
      }),
      // @ts-expect-error Node needs this for a streamed body
      duplex: "half",
    });

  it("limits per route: big for builds and GitHub push, small for everything else", () => {
    expect(bodyLimitFor("/api/orchestrate")).toBe(2_500_000);
    expect(bodyLimitFor("/api/orchestrate/qa")).toBe(DEFAULT_BODY_LIMIT);
    expect(bodyLimitFor("/api/github/push")).toBe(4_500_000);
    expect(bodyLimitFor("/api/stripe/webhook")).toBe(512 * 1024);
    expect(bodyLimitFor("/api/clarify")).toBe(DEFAULT_BODY_LIMIT);
    expect(bodyLimitFor("/api/orchestrateX")).toBe(DEFAULT_BODY_LIMIT);
  });

  it("a streamed body without Content-Length is cut off at the limit", async () => {
    await expect(readTextBody(streamed(DEFAULT_BODY_LIMIT + 1))).rejects.toBeInstanceOf(BodyTooLargeError);
    expect((await readTextBody(streamed(DEFAULT_BODY_LIMIT))).length).toBe(DEFAULT_BODY_LIMIT);
  });

  it("reads JSON like req.json(), and refuses a declared length over the limit", async () => {
    const r = new Request("http://x/api/clarify", { method: "POST", body: JSON.stringify({ prompt: "héllo" }) });
    expect(await readJsonBody(r)).toEqual({ prompt: "héllo" });
    const big = new Request("http://x/api/clarify", { method: "POST", body: "{}", headers: { "content-length": "999999" } });
    await expect(readJsonBody(big)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it("proxy.ts answers 413 to a declared oversize body, webhooks included", async () => {
    const { proxy } = await import("@/proxy");
    const { NextRequest } = await import("next/server");
    const req = (path: string, len: number) =>
      new NextRequest("http://localhost" + path, {
        method: "POST",
        headers: { "content-length": String(len), "user-agent": "Mozilla/5.0", "sec-fetch-site": "same-origin" },
      });
    expect(proxy(req("/api/stripe/webhook", 600_000)).status).toBe(413);
    expect(proxy(req("/api/clarify", 70_000)).status).toBe(413);
    expect(proxy(req("/api/orchestrate", 1_000_000)).status).not.toBe(413);
    expect(proxy(req("/api/stripe/webhook", 4_000)).status).not.toBe(413);
  });

  it("no /api route reads an unbounded body any more", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files = (readdirSync("app/api", { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => join("app/api", f));
    expect(files.length).toBeGreaterThan(30);
    const hits = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => /\b(req|request)\.(json|text|arrayBuffer|formData)\(\)/.test(l) && !/^\s*\/\//.test(l))
        .map((l) => f + ": " + l.trim())
    );
    expect(hits).toEqual([]);
  });
});

describe("plan refills never undo a concurrent token reservation", () => {
  const user = (balance: number, tier = "STANDARD") =>
    t("user").push({ id: "u1", tier, tokenBalance: balance, stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", planExpiresAt: null });
  // a build reserves 3 tokens between the webhook's read of the user and its write
  const reserveDuringWebhook = () => {
    hooks.afterUserRead = () => {
      delete hooks.afterUserRead;
      void reserveTokens("u1", 3);
    };
  };
  const balance = () => t("user")[0].tokenBalance;

  it("Stripe renewal (invoice.paid) with a balance above the allowance", async () => {
    user(40);
    reserveDuringWebhook();
    await processStripeEvent({ id: "evt_1", type: "invoice.paid", data: { object: { billing_reason: "subscription_cycle", customer: "cus_1" } } });
    expect(balance()).toBe(37); // the old code wrote back the 40 it had read
  });

  it("Stripe renewal still refills a low balance to the plan allowance", async () => {
    user(2);
    await processStripeEvent({ id: "evt_2", type: "invoice.paid", data: { object: { billing_reason: "subscription_cycle", customer: "cus_1" } } });
    expect(balance()).toBe(TIER_TOKENS.STANDARD);
  });

  it("Stripe subscription checkout", async () => {
    user(80, "FREE");
    reserveDuringWebhook();
    await processStripeEvent({
      id: "evt_3",
      type: "checkout.session.completed",
      data: { object: { mode: "subscription", client_reference_id: "u1", metadata: { plan: "PRO" }, payment_status: "paid", customer: "cus_1", subscription: "sub_2" } },
    });
    expect(t("user")[0].tier).toBe("PRO");
    expect(balance()).toBe(77);
  });

  it("Stripe upgrade raises to the new allowance, without lowering", async () => {
    user(4);
    await processStripeEvent({
      id: "evt_4",
      type: "customer.subscription.updated",
      data: { object: { id: "sub_1", status: "active", customer: "cus_1", metadata: { userId: "u1", plan: "PRO" } } },
    });
    expect(balance()).toBe(TIER_TOKENS.PRO);
  });

  it("the same Stripe event twice is applied once", async () => {
    user(2);
    const ev = { id: "evt_5", type: "invoice.paid", data: { object: { billing_reason: "subscription_cycle", customer: "cus_1" } } };
    expect(await processStripeEvent(ev)).toBe("processed");
    t("user")[0].tokenBalance = 1;
    expect(await processStripeEvent(ev)).toBe("duplicate");
    expect(balance()).toBe(1);
  });

  it("Razorpay plan purchase", async () => {
    user(60, "FREE");
    reserveDuringWebhook();
    expect(await grantRazorpayPayment({ paymentId: "pay_1", orderId: "order_1", notes: { userId: "u1", kind: "plan", plan: "PRO" } })).toBe("granted");
    expect(t("user")[0].tier).toBe("PRO");
    expect(balance()).toBe(57);
    expect(await grantRazorpayPayment({ paymentId: "pay_1", orderId: "order_1", notes: { userId: "u1", kind: "plan", plan: "PRO" } })).toBe("duplicate");
  });

  it("Razorpay plan purchase refills a low balance", async () => {
    user(1, "FREE");
    await grantRazorpayPayment({ paymentId: "pay_2", orderId: "order_2", notes: { userId: "u1", kind: "plan", plan: "STANDARD" } });
    expect(balance()).toBe(TIER_TOKENS.STANDARD);
  });
});

describe("gateway payments/status checks the token like every other gateway call", () => {
  const OLD = process.env.GATEWAY_STRIPE_TEST_KEY;
  beforeEach(() => {
    process.env.GATEWAY_STRIPE_TEST_KEY = FAKE.stripeTest();
  });
  afterEach(() => {
    process.env.GATEWAY_STRIPE_TEST_KEY = OLD;
    vi.unstubAllGlobals();
  });
  const token = "bcg_" + "a1".repeat(32);
  const call = async () => {
    const { POST } = await import("@/app/api/gateway/v1/payments/status/route");
    return POST(new Request("http://x/api/gateway/v1/payments/status", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ id: "cs_test_" + "b".repeat(20) }),
    }));
  };
  const addToken = (expiresAt: Date, blocked = false) => {
    t("gatewayToken").push({ id: "gt1", tokenHash: sha256(token), revokedAt: null, expiresAt, userId: "u1" });
    t("user").push({ id: "u1", blockedAt: blocked ? new Date() : null });
  };

  it("refuses an expired token before asking Stripe", async () => {
    const { TOKEN_RE } = await import("@/lib/gateway-validate");
    expect(TOKEN_RE.test(token)).toBe(true);
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    addToken(new Date(Date.now() - 1000));
    const res = await call();
    expect(res.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses a token whose owner is blocked", async () => {
    vi.stubGlobal("fetch", vi.fn());
    addToken(new Date(Date.now() + 3_600_000), true);
    expect((await call()).status).toBe(403);
  });

  it("a valid token still gets its answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ payment_status: "paid", amount_total: 500, metadata: { bcg_token: "gt1" } }))));
    addToken(new Date(Date.now() + 3_600_000));
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ paid: true, amountTotal: 500 });
  });
});

describe("admin and logout", () => {
  const env = process.env as Record<string, string | undefined>;
  const OLD = { ADMIN_EMAILS: env.ADMIN_EMAILS, NODE_ENV: env.NODE_ENV };
  afterEach(() => {
    env.ADMIN_EMAILS = OLD.ADMIN_EMAILS;
    env.NODE_ENV = OLD.NODE_ENV;
  });

  it("without ADMIN_EMAILS only local development has admins (a preview or test deployment has none)", () => {
    env.ADMIN_EMAILS = "";
    env.NODE_ENV = "test";
    expect(isDebugAdmin("anyone@x.com")).toBe(false);
    env.NODE_ENV = "production";
    expect(isDebugAdmin("anyone@x.com")).toBe(false);
    env.NODE_ENV = "development";
    expect(isDebugAdmin("anyone@x.com")).toBe(true);
    env.ADMIN_EMAILS = "boss@x.com";
    expect(isDebugAdmin("anyone@x.com")).toBe(false);
    expect(isDebugAdmin("BOSS@x.com")).toBe(true);
    expect(isDebugAdmin(null)).toBe(false);
  });

  it("logout cookie clearing only from this site's own pages", () => {
    const r = (h: Record<string, string>) => new Request("https://build-core.example/api/auth-clear", { method: "POST", headers: h });
    expect(sameOrigin(r({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(sameOrigin(r({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(sameOrigin(r({ "sec-fetch-site": "same-site" }))).toBe(false);
    expect(sameOrigin(r({ origin: "https://build-core.example", host: "build-core.example" }))).toBe(true);
    expect(sameOrigin(r({ origin: "https://evil.example", host: "build-core.example" }))).toBe(false);
    expect(sameOrigin(r({}))).toBe(false);
  });

  it("the auth-clear route refuses a cross-site request", async () => {
    const { POST } = await import("@/app/api/auth-clear/route");
    const res = await POST(new Request("https://build-core.example/api/auth-clear", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }));
    expect(res.status).toBe(403);
  });
});
