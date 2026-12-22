// Phase 5d: the rest of the studio's security audit. The studio's OWN payment webhooks and the Razorpay return check (signatures,
// replays, other people's orders), secrets kept out of every log, and the shared limit on browser error reports.
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE } from "./fixtures/fake-secrets";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    processStripeEvent: vi.fn(),
    grantRazorpayPayment: vi.fn(),
    auth: vi.fn(),
    reportError: vi.fn(),
    db: { aiCallLog: { create: vi.fn() } } as Record<string, Record<string, ReturnType<typeof vi.fn>>>,
  },
}));
vi.mock("@/lib/stripe-webhook", () => ({ processStripeEvent: mocks.processStripeEvent }));
vi.mock("@/lib/razorpay-grant", () => ({ grantRazorpayPayment: mocks.grantRazorpayPayment }));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({ db: mocks.db }));
vi.mock("@/lib/debug-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/debug-agent")>()), reportError: mocks.reportError }));

import { redact } from "@/lib/redact";
import { memoryLimitStore, setLimitStore } from "@/lib/rate-limit";

const j = (...p: string[]) => p.join("");
const hmacHex = (secret: string, data: string) => crypto.createHmac("sha256", secret).update(data, "utf8").digest("hex");
const req = (path: string, body: string, headers: Record<string, string> = {}) =>
  new Request("https://studio.example" + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

beforeEach(() => {
  vi.clearAllMocks();
  setLimitStore(memoryLimitStore());
});
afterEach(() => vi.unstubAllEnvs());

describe("Stripe webhook of the studio (plans and tokens)", () => {
  const secret = FAKE.webhookSecret();
  const event = JSON.stringify({ id: "evt_1", type: "invoice.paid", data: { object: { customer: "cus_1" } } });
  const signed = (body: string, t = Math.floor(Date.now() / 1000), key = secret) => `t=${t},v1=${hmacHex(key, `${t}.${body}`)}`;
  const post = async (body: string, sig?: string) => {
    const { POST } = await import("@/app/api/stripe/webhook/route");
    return POST(req("/api/stripe/webhook", body, sig ? { "stripe-signature": sig } : {}));
  };

  it("refuses everything when the webhook secret is not set", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post(event, signed(event))).status).toBe(501);
    expect(mocks.processStripeEvent).not.toHaveBeenCalled();
  });

  it("only a correctly signed event is processed", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    mocks.processStripeEvent.mockResolvedValue("processed");
    expect((await post(event)).status).toBe(400); // no signature
    expect((await post(event, signed(event, undefined, FAKE.webhookSecret() + "x"))).status).toBe(400); // other secret
    expect((await post(event.replace("cus_1", "cus_2"), signed(event))).status).toBe(400); // body changed after signing
    expect((await post(event, "t=1,v1=zz")).status).toBe(400); // garbage
    expect(mocks.processStripeEvent).not.toHaveBeenCalled();
    const ok = await post(event, signed(event));
    expect(ok.status).toBe(200);
    expect(mocks.processStripeEvent).toHaveBeenCalledWith(JSON.parse(event));
  });

  it("an old signed event (a replay after 5 minutes) is refused", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    const old = Math.floor(Date.now() / 1000) - 301;
    expect((await post(event, signed(event, old))).status).toBe(400);
    expect((await post(event, signed(event, Math.floor(Date.now() / 1000) - 200))).status).toBe(200);
  });

  it("a failure answers 500 (Stripe sends it again) and is reported; repeats are handled once by processStripeEvent (tests/security-5a)", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.processStripeEvent.mockRejectedValueOnce(new Error("db down"));
    expect((await post(event, signed(event))).status).toBe(500);
    expect(mocks.reportError).toHaveBeenCalled();
  });
});

describe("Razorpay webhook of the studio", () => {
  const secret = FAKE.webhookSecret();
  const paid = JSON.stringify({ event: "order.paid", payload: { order: { entity: { id: "order_1", notes: { userId: "u1", kind: "plan", plan: "PRO" } } }, payment: { entity: { id: "pay_1" } } } });
  const post = async (body: string, sig?: string) => {
    const { POST } = await import("@/app/api/razorpay/webhook/route");
    return POST(req("/api/razorpay/webhook", body, sig ? { "x-razorpay-signature": sig } : {}));
  };

  it("refuses everything without the secret, and anything not signed with it", async () => {
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", "");
    expect((await post(paid, hmacHex(secret, paid))).status).toBe(501);
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", secret);
    expect((await post(paid)).status).toBe(400);
    expect((await post(paid, hmacHex(secret + "x", paid))).status).toBe(400);
    expect((await post(paid.replace("PRO", "EXCLUSIVE"), hmacHex(secret, paid))).status).toBe(400); // plan changed after signing
    expect(mocks.grantRazorpayPayment).not.toHaveBeenCalled();
  });

  it("a signed order.paid grants what the order's own notes say; other events change nothing", async () => {
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", secret);
    mocks.grantRazorpayPayment.mockResolvedValue("granted");
    expect((await post(paid, hmacHex(secret, paid))).status).toBe(200);
    expect(mocks.grantRazorpayPayment).toHaveBeenCalledWith({ paymentId: "pay_1", orderId: "order_1", notes: { userId: "u1", kind: "plan", plan: "PRO" } });
    const other = JSON.stringify({ event: "payment.failed", payload: {} });
    expect((await post(other, hmacHex(secret, other))).status).toBe(200);
    expect(mocks.grantRazorpayPayment).toHaveBeenCalledTimes(1);
  });
});

describe("Razorpay return check (/api/razorpay/verify)", () => {
  const keySecret = FAKE.hexApiKeyValue();
  const body = (sig: string) => JSON.stringify({ razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: sig });
  const good = () => hmacHex(keySecret, "order_1|pay_1");
  const post = async (b: string) => {
    const { POST } = await import("@/app/api/razorpay/verify/route");
    return POST(req("/api/razorpay/verify", b));
  };
  const razorpaySays = (order: object, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(order), { status })));
  beforeEach(() => {
    vi.stubEnv("RAZORPAY_KEY_ID", FAKE.razorpayTest());
    vi.stubEnv("RAZORPAY_KEY_SECRET", keySecret);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("needs a signed-in person and Razorpay's signature", async () => {
    mocks.auth.mockResolvedValue(null);
    expect((await post(body(good()))).status).toBe(401);
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await post(body("00".repeat(32)))).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    expect(mocks.grantRazorpayPayment).not.toHaveBeenCalled();
  });

  it("what is granted comes from Razorpay's copy of the order, never from the browser; someone else's order is refused", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    razorpaySays({ status: "paid", notes: { userId: "someone-else", kind: "plan", plan: "PRO" } });
    expect((await post(body(good()))).status).toBe(400);
    razorpaySays({ status: "created", notes: { userId: "u1", kind: "plan", plan: "PRO" } });
    expect((await post(body(good()))).status).toBe(400); // not paid yet
    expect(mocks.grantRazorpayPayment).not.toHaveBeenCalled();
    razorpaySays({ status: "paid", notes: { userId: "u1", kind: "tokens", tokens: "10" } });
    mocks.grantRazorpayPayment.mockResolvedValue("granted");
    // the browser also sends its own "notes" asking for far more: ignored
    const forged = JSON.stringify({ ...JSON.parse(body(good())), notes: { userId: "u1", kind: "plan", plan: "EXCLUSIVE" } });
    expect((await post(forged)).status).toBe(200);
    expect(mocks.grantRazorpayPayment).toHaveBeenCalledWith({ paymentId: "pay_1", orderId: "order_1", notes: { userId: "u1", kind: "tokens", tokens: "10" } });
  });
});

describe("no secrets in the logs", () => {
  const secrets: [string, string][] = [
    ["Stripe key", FAKE.stripeLive()],
    ["Stripe webhook secret", FAKE.webhookSecret()],
    ["Razorpay key", FAKE.razorpayLive()],
    ["Google AI key", FAKE.googleApiKey()],
    ["OpenAI-style key", FAKE.aiApiKey()],
    ["Anthropic key", j("sk", "-ant-", "api03-", "abcdefghijklmnopqrstuvwx")],
    ["GitHub classic token", FAKE.githubToken()],
    ["GitHub fine-grained token", j("github", "_pat_", "11ABCDEFG0", "abcdefghijklmnopqrstuvwxyz0123456789")],
    ["Neon API key", j("na", "pi_", "abcdefghijklmnop", "qrstuvwxyz012345")],
    ["Render API key", j("rn", "d_", "abcdefghijklmnop", "qrstuv")],
    ["Heroku API key", j("HR", "KU-", "abcdefgh-ijkl-", "mnop-qrst-uvwxyz012345")],
    ["DigitalOcean token", j("do", "p_v1_", "0123456789abcdef".repeat(4))],
    ["AWS access key", FAKE.awsAccessKey()],
    ["JWT", FAKE.jwt()],
    ["database URL with password", FAKE.databaseUrl()],
    ["Build_Core trial token", j("bc", "g_", "a1".repeat(32))],
    ["Bearer header", "Bearer " + FAKE.sessionSecretValue()],
    ["labelled password", "password=" + FAKE.sessionSecretValue()],
    ["private key", FAKE.privateKeyHeader() + "\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n" + j("-----", "END RSA ", "PRIVATE KEY", "-----")],
  ];

  it.each(secrets)("%s is taken out", (_name, secret) => {
    const out = redact(`GitHub said no for ${secret} at 10:42 (request 7f3a)`);
    expect(out).not.toContain(secret);
    expect(out).toContain("at 10:42 (request 7f3a)"); // the useful part stays
  });

  it("e-mail addresses go; ordinary error text stays as it is", () => {
    expect(redact("User asha@example.com failed")).toBe("User [email] failed");
    const plain = "TypeError: Cannot read properties of undefined (reading 'map') at app/page.tsx:12";
    expect(redact(plain)).toBe(plain);
  });

  it("errors stored on /admin/debug go through it (reportError)", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("lib/debug-agent.ts", "utf8")).toMatch(/const message = redact\(d\.message\)/);
    expect(readFileSync("lib/debug-agent.ts", "utf8")).toMatch(/const stack = redact\(d\.stack\)/);
  });

  it("the AI call log keeps a provider's error without the key it may quote", async () => {
    const { logAiCall } = await import("@/lib/activity");
    await logAiCall({ purpose: "build", model: "gemini-3.8-flash", ok: false, ms: 10, error: `400 API key not valid: ${FAKE.googleApiKey()}` });
    const saved = mocks.db.aiCallLog.create.mock.calls[0][0].data;
    expect(saved.error).toContain("API key not valid");
    expect(saved.error).not.toContain(FAKE.googleApiKey());
  });
});

describe("browser error reports", () => {
  it("20 a minute per address, counted across every server copy", async () => {
    mocks.auth.mockResolvedValue(null);
    mocks.reportError.mockResolvedValue(undefined);
    const { POST } = await import("@/app/api/debug/report/route");
    const send = (ip: string) => POST(req("/api/debug/report", JSON.stringify({ message: "boom", route: "/" }), { "x-forwarded-for": ip }));
    for (let i = 0; i < 20; i++) expect((await send("1.2.3.4")).status).toBe(200);
    expect((await send("1.2.3.4")).status).toBe(429);
    expect((await send("5.6.7.8")).status).toBe(200);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("app/api/debug/report/route.ts", "utf8")).not.toMatch(/new Map/); // no per-copy counter left
  });
});
