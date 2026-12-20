// Runs the integration blocks of generated websites FOR REAL: their route handlers and libraries, as written into a project, with the
// real session / security / gateway files and an in-memory database (tests/fake-prisma.ts). Razorpay, Stripe and Google are simulated
// at the network boundary (fetch) and with locally signed tokens. Typecheck of the same files: the last describe block.
import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { NextResponse } from "next/server";
import { createHarness, type Harness } from "./blocks-harness";
import { createFakePrisma, type FakePrisma } from "./fake-prisma";
import { FAKE } from "./fixtures/fake-secrets";

let h: Harness;
let fake: FakePrisma;
let ipSeq = 0;
const BASE = "http://localhost:3000";
const hmac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");
const RZP_SECRET = ["rzp", "key", "secret", "for", "tests", "only"].join("-");
const RZP_WEBHOOK = ["rzp", "webhook", "secret", "for", "tests"].join("-");
const STRIPE_WEBHOOK = FAKE.webhookSecret();

beforeAll(() => {
  h = createHarness();
});
afterAll(() => h?.cleanup());
beforeEach(() => {
  fake = createFakePrisma();
  (globalThis as any).__fakeDb = fake.db;
  vi.stubEnv("SESSION_SECRET", FAKE.sessionSecretValue() + "-padding-for-length");
  vi.stubEnv("NODE_ENV", "test");
  for (const k of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "PAYMENT_PROVIDER", "BUILD_CORE_GATEWAY_URL", "BUILD_CORE_GATEWAY_TOKEN", "RESEND_API_KEY", "MAIL_FROM", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "NEXT_PUBLIC_APP_URL", "UPLOAD_MAX_MB", "UPLOAD_MAX_FILES_PER_USER", "UPLOAD_MAX_TOTAL_MB"]) vi.stubEnv(k, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const user = async (over: Record<string, unknown> = {}) => fake.db.user.create({ data: { email: `u${Math.random().toString(36).slice(2)}@example.com`, name: "Asha", passwordHash: "x", ...over } });
async function cookieFor(userId: string) {
  const { setSessionCookie } = await h.import("lib/session.ts");
  const res = await setSessionCookie(NextResponse.json({}), userId);
  return res.headers.getSetCookie().map((c: string) => c.split(";")[0]).join("; ");
}
function req(pathname: string, init: { method?: string; body?: unknown; raw?: string | FormData; cookie?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`, origin: BASE, ...(init.headers ?? {}) };
  if (init.cookie) headers.cookie = init.cookie;
  let body: BodyInit | undefined;
  if (init.raw !== undefined) body = init.raw;
  else if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers["content-type"] = "application/json";
  }
  return new Request(BASE + pathname, { method: init.method ?? (body ? "POST" : "GET"), headers, body });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonOf = async (r: Response) => ({ status: r.status, data: await r.json().catch(() => null) });

/** fetch stand-in: routes by URL, records every call. */
function stubFetch(routes: Record<string, (url: string, init?: RequestInit) => { status?: number; json: unknown }>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) return new Response(JSON.stringify({ error: "not simulated: " + url }), { status: 599 });
    const r = routes[key](url, init);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  });
  return calls;
}
const razorpayOn = () => {
  vi.stubEnv("RAZORPAY_KEY_ID", FAKE.razorpayTest());
  vi.stubEnv("RAZORPAY_KEY_SECRET", RZP_SECRET);
};

// ------------------------------------------------------------------------------------------------------------------- payments
describe("payments: signatures", () => {
  it("Stripe: valid, wrong secret, changed body, old timestamp, several v1 values, broken header", async () => {
    const { stripeWebhookSignatureOk: ok } = await h.import("lib/payment-signatures.ts");
    const body = '{"id":"evt_1"}';
    const now = 1_800_000_000;
    const header = (t: number, secret = STRIPE_WEBHOOK, b = body) => `t=${t},v1=${hmac(secret, `${t}.${b}`)}`;
    expect(ok(body, header(now), STRIPE_WEBHOOK, now)).toBe(true);
    expect(ok(body, header(now, "another-secret"), STRIPE_WEBHOOK, now)).toBe(false);
    expect(ok(body + " ", header(now), STRIPE_WEBHOOK, now)).toBe(false);
    expect(ok(body, header(now - 301), STRIPE_WEBHOOK, now)).toBe(false); // a captured request replayed later
    expect(ok(body, `t=${now},v1=${"0".repeat(64)},v1=${hmac(STRIPE_WEBHOOK, `${now}.${body}`)}`, STRIPE_WEBHOOK, now)).toBe(true); // during a secret roll
    for (const bad of [null, "", "v1=abc", `t=${now}`, `t=abc,v1=${hmac(STRIPE_WEBHOOK, body)}`, `t=${now},v1=zz`]) expect(ok(body, bad, STRIPE_WEBHOOK, now)).toBe(false);
    expect(ok(body, header(now), "", now)).toBe(false);
  });
  it("Razorpay: payment signature of order|payment and webhook signature of the raw body", async () => {
    const s = await h.import("lib/payment-signatures.ts");
    expect(s.razorpayPaymentSignatureOk("order_1", "pay_1", hmac(RZP_SECRET, "order_1|pay_1"), RZP_SECRET)).toBe(true);
    expect(s.razorpayPaymentSignatureOk("order_1", "pay_2", hmac(RZP_SECRET, "order_1|pay_1"), RZP_SECRET)).toBe(false);
    expect(s.razorpayPaymentSignatureOk("order_1", "pay_1", "not-hex", RZP_SECRET)).toBe(false);
    expect(s.razorpayWebhookSignatureOk('{"a":1}', hmac(RZP_WEBHOOK, '{"a":1}'), RZP_WEBHOOK)).toBe(true);
    expect(s.razorpayWebhookSignatureOk('{"a":2}', hmac(RZP_WEBHOOK, '{"a":1}'), RZP_WEBHOOK)).toBe(false);
    expect(s.razorpayWebhookSignatureOk('{"a":1}', null, RZP_WEBHOOK)).toBe(false);
  });
});

describe("payments: starting a payment", () => {
  const input = (over: Record<string, unknown> = {}) => ({ reference: "order:o1", amount: 125000, currency: "inr", description: "Order o1", userId: "u1", origin: BASE, returnPath: "/orders/o1", ...over });

  it("no provider set up: null (the page offers pay on delivery), nothing stored", async () => {
    const { startPayment } = await h.import("lib/payments.ts");
    expect(await startPayment(input())).toBeNull();
    expect(fake.table("payment")).toHaveLength(0);
  });
  it("bad input is refused before anything is charged: a float, too little, a strange reference, another site's return path", async () => {
    razorpayOn();
    const calls = stubFetch({});
    const { startPayment } = await h.import("lib/payments.ts");
    for (const bad of [{ amount: 1250.5 }, { amount: 50 }, { reference: "order 1; drop" }, { returnPath: "//evil.example/x" }, { returnPath: "https://evil.example" }, { currency: "rupees" }, { origin: "javascript:x" }]) {
      await expect(startPayment(input(bad)), JSON.stringify(bad)).rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
  });
  it("Razorpay: an order is created at Razorpay for the server's amount; the browser gets the public key id, never the secret", async () => {
    razorpayOn();
    const calls = stubFetch({ "https://api.razorpay.com/v1/orders": () => ({ json: { id: "order_RZP1", amount: 125000, currency: "INR", status: "created" } }) });
    const { startPayment } = await h.import("lib/payments.ts");
    const p = await startPayment(input());
    expect(p).toMatchObject({ kind: "razorpay", orderId: "order_RZP1", amount: 125000, currency: "INR", keyId: FAKE.razorpayTest(), testMode: true });
    expect(JSON.stringify(p)).not.toContain(RZP_SECRET);
    const sent = JSON.parse(String(calls[0].init?.body));
    expect(sent).toMatchObject({ amount: 125000, currency: "INR", notes: { reference: "order:o1" } });
    expect(String((calls[0].init?.headers as Record<string, string>).Authorization)).toBe("Basic " + Buffer.from(FAKE.razorpayTest() + ":" + RZP_SECRET).toString("base64"));
    expect(fake.table("payment")).toEqual([expect.objectContaining({ id: p.paymentId, provider: "razorpay", providerRef: "order_RZP1", amount: 125000, currency: "INR", status: "CREATED", reference: "order:o1", userId: "u1" })]);
  });
  it("Razorpay refuses: null, and no half payment is left behind", async () => {
    razorpayOn();
    stubFetch({ "https://api.razorpay.com/v1/orders": () => ({ status: 400, json: { error: { description: "amount too low" } } }) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { startPayment } = await h.import("lib/payments.ts");
    expect(await startPayment(input())).toBeNull();
    expect(fake.table("payment")).toHaveLength(0);
  });
  it("Stripe: the return address names the payment and Stripe's session id; the stored reference becomes the session id", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", FAKE.stripeTest());
    const calls = stubFetch({ "https://api.stripe.com/v1/checkout/sessions": () => ({ json: { id: "cs_test_abc", url: "https://checkout.stripe.com/c/pay/cs_test_abc" } }) });
    const { startPayment } = await h.import("lib/payments.ts");
    const p = await startPayment(input({ returnPath: "/orders/o1?tab=pay" }));
    expect(p).toMatchObject({ kind: "redirect", url: "https://checkout.stripe.com/c/pay/cs_test_abc", testMode: true });
    const form = new URLSearchParams(String(calls[0].init?.body));
    expect(form.get("success_url")).toBe(`${BASE}/orders/o1?tab=pay&payment=${p.paymentId}&session_id={CHECKOUT_SESSION_ID}`);
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("125000");
    expect(form.get("line_items[0][price_data][currency]")).toBe("inr");
    expect(fake.table("payment")[0]).toMatchObject({ provider: "stripe", providerRef: "cs_test_abc", status: "CREATED" });
  });
  it("a reference that is already paid is never charged again", async () => {
    razorpayOn();
    const calls = stubFetch({});
    await fake.db.payment.create({ data: { reference: "order:o1", provider: "razorpay", providerRef: "order_old", amount: 125000, currency: "INR", status: "PAID" } });
    const { startPayment } = await h.import("lib/payments.ts");
    expect(await startPayment(input())).toMatchObject({ kind: "paid" });
    expect(calls).toHaveLength(0);
  });
});

describe("payments: marking paid (Razorpay Checkout, webhooks, return page)", () => {
  async function pendingOrderPayment(provider = "razorpay", providerRef = "order_RZP1", userId: string | null = null) {
    const order = await fake.db.order.create({ data: { userId, total: 125000, status: "PENDING" } });
    const payment = await fake.db.payment.create({ data: { userId, reference: "order:" + order.id, provider, providerRef, amount: 125000, currency: "INR", status: "CREATED" } });
    return { order, payment };
  }
  const orderStatus = async (id: string) => (await fake.db.order.findUnique({ where: { id } }))?.status;
  const paidUpdates = () => fake.calls.filter((c) => c.model === "order" && c.op === "updateMany").length;

  it("Checkout verify: a valid signature marks the payment and the order PAID; a wrong one changes nothing", async () => {
    razorpayOn();
    const u = await user();
    const { order, payment } = await pendingOrderPayment("razorpay", "order_RZP1", u.id);
    const { POST } = await h.import("app/api/payments/razorpay/verify/route.ts");
    const cookie = await cookieFor(u.id);
    const bad = await jsonOf(await POST(req("/api/payments/razorpay/verify", { cookie, body: { paymentId: payment.id, razorpay_order_id: "order_RZP1", razorpay_payment_id: "pay_1", razorpay_signature: hmac("wrong", "order_RZP1|pay_1") } })));
    expect(bad.status).toBe(400);
    expect(await orderStatus(order.id)).toBe("PENDING");
    const good = await jsonOf(await POST(req("/api/payments/razorpay/verify", { cookie, body: { paymentId: payment.id, razorpay_order_id: "order_RZP1", razorpay_payment_id: "pay_1", razorpay_signature: hmac(RZP_SECRET, "order_RZP1|pay_1") } })));
    expect(good).toEqual({ status: 200, data: { status: "PAID" } });
    expect(await orderStatus(order.id)).toBe("PAID");
    expect(fake.table("payment")[0]).toMatchObject({ status: "PAID", providerPaymentId: "pay_1" });
  });
  it("Checkout verify: someone else's payment, or a signature for another order, is 404 (no information leaks)", async () => {
    razorpayOn();
    const owner = await user();
    const other = await user();
    const { payment } = await pendingOrderPayment("razorpay", "order_RZP1", owner.id);
    const { POST } = await h.import("app/api/payments/razorpay/verify/route.ts");
    const body = { paymentId: payment.id, razorpay_order_id: "order_RZP1", razorpay_payment_id: "pay_1", razorpay_signature: hmac(RZP_SECRET, "order_RZP1|pay_1") };
    expect((await POST(req("/api/payments/razorpay/verify", { cookie: await cookieFor(other.id), body }))).status).toBe(404);
    expect((await POST(req("/api/payments/razorpay/verify", { body }))).status).toBe(404);
    const otherOrder = { ...body, razorpay_order_id: "order_OTHER", razorpay_signature: hmac(RZP_SECRET, "order_OTHER|pay_1") };
    expect((await POST(req("/api/payments/razorpay/verify", { cookie: await cookieFor(owner.id), body: otherOrder }))).status).toBe(404);
    expect(fake.table("payment")[0].status).toBe("CREATED");
  });
  it("Razorpay webhook: signed payment.captured marks PAID once; a second delivery is harmless; a bad signature is refused", async () => {
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", RZP_WEBHOOK);
    const { order } = await pendingOrderPayment();
    const { POST } = await h.import("app/api/webhooks/razorpay/route.ts");
    const event = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_9", order_id: "order_RZP1", amount: 125000, currency: "INR" } } } });
    const send = (raw: string, sig: string) => POST(req("/api/webhooks/razorpay", { raw, headers: { "x-razorpay-signature": sig, "content-type": "application/json" } }));
    expect((await send(event, hmac("wrong", event))).status).toBe(400);
    expect(await orderStatus(order.id)).toBe("PENDING");
    expect((await send(event, hmac(RZP_WEBHOOK, event))).status).toBe(200);
    expect((await send(event, hmac(RZP_WEBHOOK, event))).status).toBe(200);
    expect(await orderStatus(order.id)).toBe("PAID");
    expect(paidUpdates()).toBe(1); // the order was updated exactly once
  });
  it("Razorpay webhook: an amount that does not match is NOT marked paid (and is logged for the owner)", async () => {
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", RZP_WEBHOOK);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { order } = await pendingOrderPayment();
    const { POST } = await h.import("app/api/webhooks/razorpay/route.ts");
    const event = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_9", order_id: "order_RZP1", amount: 100, currency: "INR" } } } });
    expect((await POST(req("/api/webhooks/razorpay", { raw: event, headers: { "x-razorpay-signature": hmac(RZP_WEBHOOK, event) } }))).status).toBe(200);
    expect(await orderStatus(order.id)).toBe("PENDING");
    expect(err.mock.calls.flat().join(" ")).toMatch(/PAYMENT MISMATCH/);
  });
  it("Razorpay webhook without a configured secret: 503, nothing believed", async () => {
    await pendingOrderPayment();
    const { POST } = await h.import("app/api/webhooks/razorpay/route.ts");
    const event = '{"event":"payment.captured"}';
    expect((await POST(req("/api/webhooks/razorpay", { raw: event, headers: { "x-razorpay-signature": hmac("", event) } }))).status).toBe(503);
  });
  it("Stripe webhook: completed + paid marks PAID; a failed event later does not undo it; an old timestamp is refused", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", STRIPE_WEBHOOK);
    const { order } = await pendingOrderPayment("stripe", "cs_test_abc");
    const { POST } = await h.import("app/api/webhooks/stripe/route.ts");
    const send = (obj: unknown, t = Math.floor(Date.now() / 1000)) => {
      const raw = JSON.stringify(obj);
      return POST(req("/api/webhooks/stripe", { raw, headers: { "stripe-signature": `t=${t},v1=${hmac(STRIPE_WEBHOOK, `${t}.${raw}`)}` } }));
    };
    const completed = { type: "checkout.session.completed", data: { object: { id: "cs_test_abc", payment_status: "paid", amount_total: 125000, currency: "inr", payment_intent: "pi_1" } } };
    expect((await send(completed, Math.floor(Date.now() / 1000) - 3600)).status).toBe(400);
    expect(await orderStatus(order.id)).toBe("PENDING");
    expect((await send(completed)).status).toBe(200);
    expect(await orderStatus(order.id)).toBe("PAID");
    await send({ type: "checkout.session.expired", data: { object: { id: "cs_test_abc" } } });
    expect(fake.table("payment")[0].status).toBe("PAID");
  });
  it("Stripe webhook: an unpaid completion (bank transfer pending) does not mark paid; expired marks FAILED", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", STRIPE_WEBHOOK);
    const { order } = await pendingOrderPayment("stripe", "cs_test_abc");
    const { POST } = await h.import("app/api/webhooks/stripe/route.ts");
    const send = (obj: unknown) => {
      const raw = JSON.stringify(obj);
      const t = Math.floor(Date.now() / 1000);
      return POST(req("/api/webhooks/stripe", { raw, headers: { "stripe-signature": `t=${t},v1=${hmac(STRIPE_WEBHOOK, `${t}.${raw}`)}` } }));
    };
    await send({ type: "checkout.session.completed", data: { object: { id: "cs_test_abc", payment_status: "unpaid", amount_total: 125000, currency: "inr" } } });
    expect(await orderStatus(order.id)).toBe("PENDING");
    await send({ type: "checkout.session.expired", data: { object: { id: "cs_test_abc" } } });
    expect(fake.table("payment")[0].status).toBe("FAILED");
  });
  it("Return page: confirm asks Stripe directly; only the payment's owner can ask", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", FAKE.stripeTest());
    const u = await user();
    const other = await user();
    const { order, payment } = await pendingOrderPayment("stripe", "cs_test_abc", u.id);
    stubFetch({ "https://api.stripe.com/v1/checkout/sessions/cs_test_abc": () => ({ json: { id: "cs_test_abc", payment_status: "paid", amount_total: 125000, currency: "inr", payment_intent: "pi_2" } }) });
    const { POST } = await h.import("app/api/payments/confirm/route.ts");
    expect((await POST(req("/api/payments/confirm", { cookie: await cookieFor(other.id), body: { paymentId: payment.id } }))).status).toBe(404);
    expect(await orderStatus(order.id)).toBe("PENDING");
    expect(await jsonOf(await POST(req("/api/payments/confirm", { cookie: await cookieFor(u.id), body: { paymentId: payment.id } })))).toEqual({ status: 200, data: { status: "PAID" } });
    expect(await orderStatus(order.id)).toBe("PAID");
  });
  it("Return page: Stripe says unpaid -> still CREATED; the status route shows it to the owner only", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", FAKE.stripeTest());
    const u = await user();
    const { payment } = await pendingOrderPayment("stripe", "cs_test_abc", u.id);
    stubFetch({ "https://api.stripe.com/v1/checkout/sessions/": () => ({ json: { payment_status: "unpaid" } }) });
    const confirm = (await h.import("app/api/payments/confirm/route.ts")).POST;
    expect((await jsonOf(await confirm(req("/api/payments/confirm", { cookie: await cookieFor(u.id), body: { paymentId: payment.id } })))).data).toEqual({ status: "CREATED" });
    const status = (await h.import("app/api/payments/[id]/route.ts")).GET;
    expect((await jsonOf(await status(req("/api/payments/" + payment.id, { cookie: await cookieFor(u.id) }), params(payment.id)))).data.payment).toMatchObject({ status: "CREATED", amount: 125000 });
    expect((await status(req("/api/payments/" + payment.id), params(payment.id))).status).toBe(404);
  });
  it("the AI's own payment hook (a booking) is called once with the payment", async () => {
    const hooks = await h.import("lib/payment-hooks.ts");
    const spy = vi.spyOn(hooks, "onPaymentPaid");
    const { markPaid } = await h.import("lib/payments.ts");
    await fake.db.payment.create({ data: { reference: "booking:b1", provider: "razorpay", providerRef: "order_B", amount: 50000, currency: "INR", status: "CREATED" } });
    expect(await markPaid({ provider: "razorpay", providerRef: "order_B", amount: 50000, currency: "INR" })).toBe("paid");
    expect(await markPaid({ provider: "razorpay", providerRef: "order_B", amount: 50000, currency: "INR" })).toBe("already");
    expect(await markPaid({ provider: "stripe", providerRef: "order_B" })).toBe("unknown"); // another provider cannot mark it
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toMatchObject({ reference: "booking:b1", amount: 50000 });
  });
});

// ------------------------------------------------------------------------------------------------------------- notifications
describe("notifications and email templates", () => {
  it("notify stores a notification, keeps only links to this site, and never throws", async () => {
    const u = await user();
    const { notify, notifyAdmins } = await h.import("lib/notify.ts");
    expect(await notify(u.id, { type: "order", title: "  Order   shipped ", body: "On its way", link: "/orders/1" })).toBe(true);
    expect(await notify(u.id, { type: "x", title: "Phish", body: "b", link: "//evil.example/login" })).toBe(true);
    expect(await notify(u.id, { type: "x", title: "Phish 2", body: "b", link: "https://evil.example" })).toBe(true);
    expect(fake.table("notification").map((n) => [n.title, n.link])).toEqual([["Order shipped", "/orders/1"], ["Phish", null], ["Phish 2", null]]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    (globalThis as any).__fakeDb = new Proxy({}, { get: () => ({ create: async () => { throw new Error("db down"); } }) });
    expect(await notify(u.id, { type: "x", title: "t", body: "b" })).toBe(false);
    (globalThis as any).__fakeDb = fake.db;
    await user({ role: "ADMIN" });
    await user({ role: "ADMIN" });
    expect(await notifyAdmins({ type: "new-order", title: "New order", body: "b" })).toBe(2);
  });
  it("the list and 'mark as read' only ever see the signed-in user's own notifications", async () => {
    const a = await user();
    const b = await user();
    const { notify } = await h.import("lib/notify.ts");
    await notify(a.id, { type: "x", title: "for a", body: "" });
    await notify(b.id, { type: "x", title: "for b", body: "" });
    const bId = fake.table("notification").find((n) => n.userId === b.id)!.id;
    const list = (await h.import("app/api/notifications/route.ts")).GET;
    const read = (await h.import("app/api/notifications/read/route.ts")).POST;
    expect((await list(req("/api/notifications"))).status).toBe(401);
    const mine = await jsonOf(await list(req("/api/notifications", { cookie: await cookieFor(a.id) })));
    expect(mine.data.notifications.map((n: { title: string }) => n.title)).toEqual(["for a"]);
    expect(mine.data.unread).toBe(1);
    expect((await jsonOf(await read(req("/api/notifications/read", { cookie: await cookieFor(a.id), body: { ids: [bId] } })))).data).toEqual({ updated: 0 });
    expect(fake.table("notification").find((n) => n.id === bId)!.readAt).toBeNull();
    expect((await jsonOf(await read(req("/api/notifications/read", { cookie: await cookieFor(a.id), body: { all: true } })))).data).toEqual({ updated: 1 });
    expect((await read(req("/api/notifications/read", { cookie: await cookieFor(a.id), body: { all: true, ids: ["x"] } }))).status).toBe(400);
  });
  it("emails: every value is escaped, only https links (or localhost) are used, subjects have no line breaks", async () => {
    const { renderEmail } = await h.import("lib/email-templates.ts");
    const e = renderEmail("order-confirmation", { name: "<script>alert(1)</script>", orderId: "A1\r\nBcc: x@evil", total: "₹1,250.00", link: "https://shop.example/orders/A1" }, "Chai & Craft");
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.html).toContain("Chai &amp; Craft");
    expect(e.subject).not.toMatch(/[\r\n]/);
    expect(e.text).toContain("View your order: https://shop.example/orders/A1");
    for (const link of ["javascript:alert(1)", "http://evil.example", 'https://x.example/"onmouseover="x']) expect(renderEmail("welcome", { link }).html, link).not.toContain("href");
    expect(renderEmail("password-reset", { link: "http://localhost:3000/reset-password?token=abc" }).text).toContain("http://localhost:3000/reset-password?token=abc");
  });
  it("sendTemplate passes the HTML only to the owner's own Resend key, and the trial gateway gets text only", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_" + "test_" + "key");
    vi.stubEnv("MAIL_FROM", "Shop <no-reply@shop.example>");
    const calls = stubFetch({ "https://api.resend.com/emails": () => ({ json: { id: "e1" } }), "https://gw.example": () => ({ json: {} }) });
    const { sendTemplate } = await h.import("lib/email-templates.ts");
    expect(await sendTemplate("a@example.com", "welcome", { name: "Asha" })).toMatchObject({ delivered: true, via: "resend" });
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({ to: ["a@example.com"], subject: expect.stringMatching(/^Welcome/), html: expect.stringContaining("<p>Hi Asha,</p>") });
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("BUILD_CORE_GATEWAY_URL", "https://gw.example");
    vi.stubEnv("BUILD_CORE_GATEWAY_TOKEN", "t");
    await sendTemplate("a@example.com", "welcome", {});
    expect(Object.keys(JSON.parse(String(calls[1].init?.body))).sort()).toEqual(["subject", "text", "to"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------- uploads
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj << >> endobj\n");
const zip = (...names: string[]) => new TextEncoder().encode("PK\x03\x04" + names.join("\0") + "\0rest");
const EXE = Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]);

describe("file uploads", () => {
  it("the type comes from the bytes: real files pass, disguised and dangerous ones are refused", async () => {
    const { sniffFile, safeFileName, contentDisposition } = await h.import("lib/file-check.ts");
    expect(sniffFile(PNG, "a.png")?.mime).toBe("image/png");
    expect(sniffFile(PDF, "x.pdf")?.mime).toBe("application/pdf");
    expect(sniffFile(zip("[Content_Types].xml", "word/document.xml"), "cv.docx")?.ext).toBe("docx");
    expect(sniffFile(zip("[Content_Types].xml", "xl/workbook.xml"), "s.xlsx")?.ext).toBe("xlsx");
    expect(sniffFile(new TextEncoder().encode("name,qty\nTea,2\n"), "list.csv")?.mime).toBe("text/csv");
    expect(sniffFile(EXE, "photo.png")).toBeNull(); // a program renamed to .png
    expect(sniffFile(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'), "logo.svg")).toBeNull();
    expect(sniffFile(new TextEncoder().encode("<!doctype html><script>steal()</script>"), "notes.txt")).toBeNull();
    expect(sniffFile(zip("[Content_Types].xml", "word/document.xml", "word/vbaProject.bin"), "macro.docx")).toBeNull();
    expect(sniffFile(zip("evil.exe"), "a.docx")).toBeNull();
    expect(sniffFile(Uint8Array.from([0x41, 0, 0x42, 0x43]), "a.txt")).toBeNull();
    expect(safeFileName("../../etc/pass\u0000wd.exe", "pdf")).toBe("passwd.pdf");
    expect(safeFileName('C:\\Users\\me\\"report".PNG', "png")).toBe("report.png");
    expect(contentDisposition("रिपोर्ट \"1\".pdf", false)).toBe(`attachment; filename="_______ _1_.pdf"; filename*=UTF-8''${encodeURIComponent('रिपोर्ट "1".pdf')}`);
  });

  const upload = async (bytes: Uint8Array, name: string, cookie?: string, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.append("file", new File([new Uint8Array(bytes)], name));
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    const { POST } = await h.import("app/api/files/route.ts");
    return jsonOf(await POST(req("/api/files", { raw: fd, cookie })));
  };

  it("upload: sign-in required, type and size checked, quota enforced, only admins publish", async () => {
    const u = await user();
    const cookie = await cookieFor(u.id);
    expect((await upload(PNG, "a.png")).status).toBe(401);
    expect((await upload(EXE, "photo.png", cookie)).status).toBe(415);
    const ok = await upload(PNG, "../a photo.png", cookie, { public: "1" });
    expect(ok.status).toBe(201);
    expect(ok.data.file).toMatchObject({ name: "a photo.png", mime: "image/png", size: PNG.length, public: false, url: "/api/files/" + ok.data.file.id });
    vi.stubEnv("UPLOAD_MAX_MB", "1");
    expect((await upload(new Uint8Array(1024 * 1024 + 10).fill(0x41), "big.txt", cookie)).status).toBe(413);
    vi.stubEnv("UPLOAD_MAX_FILES_PER_USER", "1");
    expect((await upload(PDF, "b.pdf", cookie)).status).toBe(409);
    const admin = await user({ role: "ADMIN" });
    expect((await upload(PDF, "brochure.pdf", await cookieFor(admin.id), { public: "1" })).data.file.public).toBe(true);
  });
  it("download: the owner and admins get the file with safe headers; anyone else gets 404; public files open for all", async () => {
    const owner = await user();
    const other = await user();
    const admin = await user({ role: "ADMIN" });
    const doc = await upload(zip("[Content_Types].xml", "word/document.xml"), "cv.docx", await cookieFor(owner.id));
    const id = doc.data.file.id;
    const { GET, DELETE } = await h.import("app/api/files/[id]/route.ts");
    expect((await GET(req("/api/files/" + id), params(id))).status).toBe(404);
    expect((await GET(req("/api/files/" + id, { cookie: await cookieFor(other.id) }), params(id))).status).toBe(404);
    const mine = await GET(req("/api/files/" + id, { cookie: await cookieFor(owner.id) }), params(id));
    expect(mine.status).toBe(200);
    expect(mine.headers.get("content-disposition")).toMatch(/^attachment; filename="cv\.docx"/);
    expect(mine.headers.get("x-content-type-options")).toBe("nosniff");
    expect(mine.headers.get("content-security-policy")).toMatch(/sandbox/);
    expect(mine.headers.get("cache-control")).toBe("private, no-store");
    expect((await GET(req("/api/files/" + id, { cookie: await cookieFor(admin.id) }), params(id))).status).toBe(200);
    const img = await upload(PNG, "logo.png", await cookieFor(admin.id), { public: "1" });
    const pub = await GET(req("/api/files/" + img.data.file.id), params(img.data.file.id));
    expect(pub.status).toBe(200);
    expect(pub.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(new Uint8Array(await pub.arrayBuffer())).toEqual(PNG);
    expect((await DELETE(req("/api/files/" + id, { method: "DELETE", cookie: await cookieFor(other.id) }), params(id))).status).toBe(404);
    expect((await DELETE(req("/api/files/" + id, { method: "DELETE", cookie: await cookieFor(owner.id) }), params(id))).status).toBe(200);
    expect(fake.table("upload").map((f) => f.name)).toEqual(["logo.png"]);
  });
  it("the list shows only the user's own files, without their contents", async () => {
    const a = await user();
    const b = await user();
    await upload(PNG, "a.png", await cookieFor(a.id));
    await upload(PDF, "b.pdf", await cookieFor(b.id));
    const { GET } = await h.import("app/api/files/route.ts");
    const r = await jsonOf(await GET(req("/api/files", { cookie: await cookieFor(a.id) })));
    expect(r.data.files.map((f: { name: string }) => f.name)).toEqual(["a.png"]);
    expect(r.data.files[0].data).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------------------------- maps
describe("maps", () => {
  it("coordinates give an OpenStreetMap pin; an address gives Google's public embed; nothing valid gives nothing", async () => {
    const { mapEmbedUrl, directionsUrl } = await h.import("lib/maps.ts");
    const osm = mapEmbedUrl({ lat: "12.9716", lng: 77.5946 });
    expect(osm).toMatch(/^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=[^&]+&layer=mapnik&marker=12\.971600%2C77\.594600$/);
    expect(mapEmbedUrl({ address: "12 MG Road, Bengaluru & more\n<script>" })).toBe("https://www.google.com/maps?q=" + encodeURIComponent("12 MG Road, Bengaluru & more <script>") + "&output=embed");
    expect(mapEmbedUrl({ lat: 999, lng: 77, address: "Pune" })).toMatch(/q=Pune/); // a broken pin falls back to the address
    expect(mapEmbedUrl({ lat: 0, lng: 0 })).toBeNull();
    expect(mapEmbedUrl({ address: "   " })).toBeNull();
    expect(directionsUrl({ lat: 12.9716, lng: 77.5946 })).toBe("https://www.google.com/maps/dir/?api=1&destination=12.971600%2C77.594600");
    expect(directionsUrl({ address: "Connaught Place, Delhi" })).toBe("https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent("Connaught Place, Delhi"));
  });
});

// ------------------------------------------------------------------------------------------------------------ Google login
describe("sign in with Google", () => {
  const CLIENT_ID = "test-client.apps.googleusercontent.com";
  let signer: { sign: (claims: Record<string, unknown>) => Promise<string> };
  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    const oauth = await h.import("lib/google-oauth.ts");
    oauth.setGoogleKeys(createLocalJWKSet({ keys: [jwk] }));
    signer = { sign: (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer("https://accounts.google.com").setAudience(CLIENT_ID).setIssuedAt().setExpirationTime("10m").sign(privateKey) };
  });
  afterAll(async () => (await h.import("lib/google-oauth.ts")).setGoogleKeys(null));
  const on = () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", BASE);
  };
  /** Step 1 for real, then Google's answer: returns the callback's response. */
  async function signIn(claims: (nonce: string) => Record<string, unknown>, opts: { next?: string; state?: string; tamper?: boolean } = {}) {
    const start = (await h.import("app/api/auth/google/route.ts")).GET;
    const r1 = await start(req("/api/auth/google?next=" + encodeURIComponent(opts.next ?? "/orders")));
    const to = new URL(r1.headers.get("location")!);
    const cookie = r1.headers.getSetCookie().map((c: string) => c.split(";")[0]).join("; ");
    const nonce = to.searchParams.get("nonce")!;
    const token = await signer.sign(claims(nonce));
    const calls = stubFetch({ "https://oauth2.googleapis.com/token": () => ({ json: { id_token: token, access_token: "a" } }) });
    const back = (await h.import("app/api/auth/google/callback/route.ts")).GET;
    const state = opts.state ?? to.searchParams.get("state")!;
    const res = await back(req(`/api/auth/google/callback?code=c0de&state=${encodeURIComponent(state)}`, { cookie: opts.tamper ? cookie.replace(/.$/, "x") : cookie }));
    return { res, start: r1, to, calls, location: res.headers.get("location") ?? "", cookies: res.headers.getSetCookie() as string[] };
  }
  const claims = (over: Record<string, unknown> = {}) => (nonce: string) => ({ sub: "g-123", email: "Asha@Gmail.com", email_verified: true, name: "Asha K", nonce, ...over });

  it("PKCE challenge is SHA-256 of the verifier; the signed state survives the round trip and nothing else does", async () => {
    const o = await h.import("lib/google-oauth.ts");
    const { verifier, challenge } = o.pkcePair();
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const s = { state: "s", verifier, nonce: "n", next: "/x", exp: 2_000_000_000 };
    const sealed = o.sealState(s, "k".repeat(32));
    expect(o.openState(sealed, "k".repeat(32), 1_900_000_000)).toEqual(s);
    expect(o.openState(sealed, "other-secret", 1_900_000_000)).toBeNull();
    expect(o.openState(sealed.replace(/^./, "x"), "k".repeat(32), 1_900_000_000)).toBeNull();
    expect(o.openState(sealed, "k".repeat(32), 2_000_000_001)).toBeNull(); // expired
  });
  it("not set up: back to /login with a clear error code, nothing else happens", async () => {
    const start = (await h.import("app/api/auth/google/route.ts")).GET;
    const r = await start(req("/api/auth/google"));
    expect(r.headers.get("location")).toBe(BASE + "/login?error=google_unavailable");
    const status = (await h.import("app/api/auth/google/status/route.ts")).GET;
    expect(await (await status()).json()).toEqual({ enabled: false });
  });
  it("step 1 sends the person to Google with PKCE, a state and a nonce, and remembers them in an httpOnly, SameSite=Lax cookie", async () => {
    on();
    const start = (await h.import("app/api/auth/google/route.ts")).GET;
    const r = await start(req("/api/auth/google?next=" + encodeURIComponent("//evil.example")));
    const to = new URL(r.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_id: CLIENT_ID, redirect_uri: BASE + "/api/auth/google/callback", response_type: "code", scope: "openid email profile", code_challenge_method: "S256" });
    const set = r.headers.getSetCookie().join("\n");
    expect(set).toMatch(/g_oauth=/);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=lax/i);
    expect(set).toMatch(/Path=\/api\/auth\/google/);
    const o = await h.import("lib/google-oauth.ts");
    const saved = o.openState(decodeURIComponent(set.match(/g_oauth=([^;]+)/)![1]), process.env.SESSION_SECRET!);
    expect(saved.next).toBe("/dashboard"); // another site is never a destination
    expect(saved.state).toBe(to.searchParams.get("state"));
  });
  it("a new person: account created with the Google id, signed in, sent to where they wanted; PKCE verifier sent to Google", async () => {
    on();
    const r = await signIn(claims());
    expect(r.location).toBe(BASE + "/orders");
    expect(r.cookies.some((c) => /^session=.+HttpOnly/i.test(c))).toBe(true);
    expect(fake.table("user")).toEqual([expect.objectContaining({ email: "asha@gmail.com", name: "Asha K", googleId: "g-123", role: "USER" })]);
    expect(fake.table("user")[0].passwordHash).toMatch(/^\$2[aby]\$/); // a random password nobody knows
    const sent = new URLSearchParams(String(r.calls[0].init?.body));
    expect(sent.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent.get("redirect_uri")).toBe(BASE + "/api/auth/google/callback");
  });
  it("an existing account with the same email is linked, not duplicated; the next sign-in finds it by Google id", async () => {
    on();
    const u = await user({ email: "asha@gmail.com" });
    await signIn(claims());
    expect(fake.table("user")).toHaveLength(1);
    expect(fake.table("user")[0]).toMatchObject({ id: u.id, googleId: "g-123" });
    await signIn(claims({ email: "renamed@gmail.com" }));
    expect(fake.table("user")).toHaveLength(1);
  });
  it("refused: a changed state, a tampered cookie, another nonce, an unverified email, another site's token, a blocked account, an email linked to another Google account", async () => {
    on();
    expect((await signIn(claims(), { state: "forged" })).location).toBe(BASE + "/login?error=google_state");
    expect((await signIn(claims(), { tamper: true })).location).toBe(BASE + "/login?error=google_state");
    expect((await signIn(() => ({ sub: "g-1", email: "a@gmail.com", email_verified: true, nonce: "not-ours" }))).location).toBe(BASE + "/login?error=google_failed");
    expect((await signIn(claims({ email_verified: false }))).location).toBe(BASE + "/login?error=google_failed");
    expect(fake.table("user")).toHaveLength(0);
    await user({ email: "blocked@gmail.com", blockedAt: new Date() });
    const blocked = await signIn(claims({ sub: "g-b", email: "blocked@gmail.com" }));
    expect(blocked.location).toBe(BASE + "/login?error=google_blocked");
    expect(blocked.cookies.some((c) => /^session=[^;]+/.test(c) && !/^session=;/.test(c))).toBe(false);
    await user({ email: "taken@gmail.com", googleId: "g-original" });
    expect((await signIn(claims({ sub: "g-intruder", email: "taken@gmail.com" }))).location).toBe(BASE + "/login?error=google_other_account");
  });
  it("a token for another app (wrong audience) is refused", async () => {
    on();
    const o = await h.import("lib/google-oauth.ts");
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k2", alg: "RS256" };
    const token = await new SignJWT({ sub: "g", email: "a@gmail.com", email_verified: true, nonce: "n" }).setProtectedHeader({ alg: "RS256", kid: "k2" }).setIssuer("https://accounts.google.com").setAudience("someone-else").setExpirationTime("5m").sign(privateKey);
    expect(await o.verifyGoogleIdToken(token, CLIENT_ID, "n", createLocalJWKSet({ keys: [jwk] }))).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------------------- type check
describe("the block files compile (TypeScript, strict)", () => {
  it("no type errors in any block file, with the real injected session / security / gateway files", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules") continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name)) files.push(p);
      }
    };
    walk(h.dir);
    const program = ts.createProgram(files, {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2017,
      lib: ["lib.dom.d.ts", "lib.dom.iterable.d.ts", "lib.esnext.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve,
      esModuleInterop: true,
      skipLibCheck: true,
      isolatedModules: true,
      resolveJsonModule: true,
      types: ["node", "react"],
      typeRoots: [path.join(h.dir, "node_modules", "@types")],
    });
    const problems = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.file && d.file.fileName.startsWith(h.dir) && !d.file.fileName.includes("node_modules"))
      .map((d) => `${path.relative(h.dir, d.file!.fileName)}:${d.file!.getLineAndCharacterOfPosition(d.start ?? 0).line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
    expect(problems).toEqual([]);
  }, 120_000);
});
