// Consent and privacy (India DPDP Act): required consent (terms, privacy notice, 18+) apart from the OPTIONAL "use my prompts to
// improve Build_Core", proof of every decision, withdrawal at any time, the server refusing prompts without consent, personal
// details removed from anything used for improvement, erasure on request, automatic deletion of old logs, and the notice itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import fs from "node:fs";
import { FAKE } from "./fixtures/fake-secrets";

const m = vi.hoisted(() => {
  const calls: { op: string; args: unknown }[] = [];
  const rec = (op: string, value: unknown = {}) => (args: unknown) => {
    calls.push({ op, args });
    return Promise.resolve(typeof value === "function" ? (value as (a: unknown) => unknown)(args) : value);
  };
  const state = { user: null as Record<string, unknown> | null, throwOnFind: false };
  const db: Record<string, unknown> = {
    user: {
      update: rec("user.update"),
      findUnique: (args: unknown) => {
        calls.push({ op: "user.findUnique", args });
        if (state.throwOnFind) return Promise.reject(new Error("db down"));
        return Promise.resolve(state.user);
      },
      delete: rec("user.delete"),
    },
    consentRecord: { create: rec("consent.create"), findMany: rec("consent.findMany", []) },
    buildJob: { findMany: rec("buildJob.findMany", [{ id: "j1" }, { id: "j2" }]), deleteMany: rec("buildJob.deleteMany", { count: 2 }) },
    buildEvent: { deleteMany: rec("buildEvent.deleteMany", { count: 9 }) },
    buildVersion: { deleteMany: rec("buildVersion.deleteMany", { count: 3 }) },
    siteDeployment: { deleteMany: rec("siteDeployment.deleteMany", { count: 1 }) },
    gatewayToken: { deleteMany: rec("gatewayToken.deleteMany", { count: 0 }) },
    accessRequest: { deleteMany: rec("accessRequest.deleteMany", { count: 1 }) },
    userActivity: { deleteMany: rec("userActivity.deleteMany", { count: 4 }) },
    loginEvent: { deleteMany: rec("loginEvent.deleteMany", { count: 5 }) },
    emailVerification: { deleteMany: rec("emailVerification.deleteMany", { count: 0 }) },
    aiCallLog: { updateMany: rec("aiCallLog.updateMany", { count: 7 }) },
    errorLog: { updateMany: rec("errorLog.updateMany", { count: 1 }), deleteMany: rec("errorLog.deleteMany", { count: 2 }) },
    razorpayPayment: { deleteMany: rec("razorpayPayment.deleteMany", { count: 0 }), updateMany: rec("razorpayPayment.updateMany", { count: 0 }) },
  };
  db.$transaction = (arg: unknown) => (typeof arg === "function" ? (arg as (tx: unknown) => unknown)(db) : Promise.all(arg as unknown[]));
  return { calls, state, db, auth: vi.fn(), erase: vi.fn(), logAdmin: vi.fn() };
});

vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/auth", () => ({ auth: m.auth }));
vi.mock("@/lib/debug-agent", () => ({ reportError: vi.fn(), isDebugAdmin: () => false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));

import { activityRetentionDays, canContinue, improvementRecords, needsConsent, parseConsent, scrubPersonalData, TERMS_VERSION } from "@/lib/consent";

const req = (body: unknown) => new Request("https://buildcore.com/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ops = () => m.calls.map((c) => c.op);
beforeEach(() => {
  m.calls.length = 0;
  m.state.user = null;
  m.state.throwOnFind = false;
  m.auth.mockResolvedValue({ user: { id: "u1", email: "asha@example.com" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("what consent is needed", () => {
  it("acceptances of older terms, or without the age confirmation, do not count", () => {
    const now = new Date();
    expect(needsConsent({ termsAccepted: true, termsVersion: TERMS_VERSION, ageConfirmedAt: now })).toBe(false);
    expect(needsConsent({ termsAccepted: true, termsVersion: null, ageConfirmedAt: null })).toBe(true); // everyone who accepted the old terms
    expect(needsConsent({ termsAccepted: true, termsVersion: "2020-01-01", ageConfirmedAt: now })).toBe(true);
    expect(needsConsent({ termsAccepted: true, termsVersion: TERMS_VERSION, ageConfirmedAt: null })).toBe(true);
    expect(needsConsent({ termsAccepted: false, termsVersion: TERMS_VERSION, ageConfirmedAt: now })).toBe(true);
  });
  it("the two required boxes must really be ticked; 'improve' is off unless it is exactly true", () => {
    expect(parseConsent({ acceptTerms: true, adult: true })).toEqual({ ok: true, choice: { acceptTerms: true, adult: true, improve: false } });
    expect(parseConsent({ acceptTerms: true, adult: true, improve: "true" })).toMatchObject({ choice: { improve: false } });
    expect(parseConsent({ acceptTerms: true, adult: true, improve: true })).toMatchObject({ choice: { improve: true } });
    expect(parseConsent({ acceptTerms: "yes", adult: true })).toMatchObject({ ok: false, error: expect.stringContaining("Terms") });
    expect(parseConsent({ acceptTerms: true })).toMatchObject({ ok: false, error: expect.stringContaining("18") });
    expect(parseConsent(null)).toMatchObject({ ok: false });
  });
});

describe("POST /api/terms (the consent page)", () => {
  it("saves the version, the age confirmation and both decisions as proof; the optional one defaults to no", async () => {
    const { POST } = await import("@/app/api/terms/route");
    const res = await POST(req({ acceptTerms: true, adult: true }));
    expect(res.status).toBe(200);
    const update = m.calls.find((c) => c.op === "user.update")!.args as { data: Record<string, unknown> };
    expect(update.data).toMatchObject({ termsAccepted: true, termsVersion: TERMS_VERSION, improveConsent: false });
    expect(update.data.ageConfirmedAt).toBeInstanceOf(Date);
    const records = m.calls.filter((c) => c.op === "consent.create").map((c) => (c.args as { data: Record<string, unknown> }).data);
    expect(records).toEqual([
      { userId: "u1", purpose: "TERMS", granted: true, version: TERMS_VERSION, source: "consent-page" },
      { userId: "u1", purpose: "IMPROVE", granted: false, version: TERMS_VERSION, source: "consent-page" },
    ]);
  });
  it("refuses without the required boxes, and without a signed-in person", async () => {
    const { POST } = await import("@/app/api/terms/route");
    expect((await POST(req({ acceptTerms: true, adult: false, improve: true }))).status).toBe(400);
    expect(ops()).not.toContain("user.update");
    m.auth.mockResolvedValueOnce(null);
    expect((await POST(req({ acceptTerms: true, adult: true }))).status).toBe(401);
  });
});

describe("/api/account/privacy (switch it off at any time)", () => {
  it("switching changes the account and records the decision; only a real boolean is accepted", async () => {
    const { POST, GET } = await import("@/app/api/account/privacy/route");
    expect((await POST(req({ improve: "no" }))).status).toBe(400);
    const res = await POST(req({ improve: false }));
    expect(await res.json()).toEqual({ improve: false });
    expect((m.calls.find((c) => c.op === "user.update")!.args as { data: Record<string, unknown> }).data).toMatchObject({ improveConsent: false });
    expect((m.calls.find((c) => c.op === "consent.create")!.args as { data: Record<string, unknown> }).data).toMatchObject({ purpose: "IMPROVE", granted: false, source: "privacy-settings" });
    m.auth.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);
  });
});

describe("the server refuses prompts without the current consent", () => {
  it("403 CONSENT_REQUIRED for old acceptances, nothing for current ones, 503 when it cannot check", async () => {
    const { consentMissing } = await import("@/lib/consent-guard");
    m.state.user = { termsAccepted: true, termsVersion: null, ageConfirmedAt: null };
    const old = await consentMissing("u1");
    expect(old?.status).toBe(403);
    expect(await old?.json()).toMatchObject({ code: "CONSENT_REQUIRED" });
    m.state.user = { termsAccepted: true, termsVersion: TERMS_VERSION, ageConfirmedAt: new Date() };
    expect(await consentMissing("u1")).toBeNull();
    m.state.throwOnFind = true;
    expect((await consentMissing("u1"))?.status).toBe(503);
  });
  it("every route that sends a person's words to the AI checks it right after sign-in", () => {
    for (const f of ["app/api/orchestrate/route.ts", "app/api/clarify/route.ts", "app/api/enhance/route.ts", "app/api/voice/session/route.ts", "app/api/voice/turn/route.ts"]) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).toMatch(/const noConsent = await consentMissing\([^)]+\);[^\n]*\n\s*if \(noConsent\) return noConsent;/);
      expect(src.indexOf("consentMissing("), f).toBeLessThan(src.indexOf("readJsonBody(req)"));
    }
    expect(fs.readFileSync("app/orchestrate/page.tsx", "utf8")).toContain("if (needsConsent(dbUser))");
  });
});

describe("personal details out of anything used to improve Build_Core", () => {
  it("emails, phones, UPI IDs, PAN, GSTIN, Aadhaar, card numbers, IP addresses, keys and secret links are removed", () => {
    const text = [
      "Shop for Asha, mail asha.k@gmail.com or call +91 98765 43210 / 9123456780.",
      "UPI asha@okhdfcbank, PAN ABCDE1234F, GSTIN 29ABCDE1234F1Z5, Aadhaar 2345 6789 0123.",
      "Card 4111 1111 1111 1111, server 192.168.1.20,",
      `key ${FAKE.stripeLive()} and https://x.example/reset?token=abc123.`,
    ].join(" ");
    const out = scrubPersonalData(text);
    for (const gone of ["asha.k@gmail.com", "98765 43210", "9123456780", "asha@okhdfcbank", "ABCDE1234F", "29ABCDE1234F1Z5", "2345 6789 0123", "4111 1111 1111 1111", "192.168.1.20", FAKE.stripeLive(), "token=abc123"]) {
      expect(out, gone).not.toContain(gone);
    }
    expect(out).toContain("Shop for Asha");
    expect(out).toMatch(/\[email\].*\[phone\].*\[upi-id\].*\[pan\].*\[gstin\].*\[aadhaar\]/);
  });
  it("only consenting people's prompts, never about children or health, without the account it came from", () => {
    const at = new Date("2026-12-20T10:00:00Z");
    const rows = [
      { id: "h1", prompt: "A bakery site, call 9876543210", createdAt: at, user: { improveConsent: true } },
      { id: "h2", prompt: "A tailoring shop", createdAt: at, user: { improveConsent: false } },
      { id: "h3", prompt: "A school portal for kids", createdAt: at, user: { improveConsent: true } },
      { id: "h4", prompt: "Clinic for patients", createdAt: at, user: { improveConsent: true } },
      { id: "h5", prompt: "   ", createdAt: at, user: { improveConsent: true } },
    ];
    expect(improvementRecords(rows, (id) => `ref-${id}`)).toEqual([{ ref: "ref-h1", prompt: "A bakery site, call [phone]", month: "2026-12" }]);
    const src = fs.readFileSync("scripts/export-improvement-data.ts", "utf8");
    expect(src).toContain("where: { user: { improveConsent: true } }");
    expect(src).toMatch(/select: \{ id: true, prompt: true, createdAt: true, user: \{ select: \{ improveConsent: true \} \} \}/); // never the generated code
  });
});

describe("erasure and retention", () => {
  it("an account is erased in one go; payment references stay for tax law; cost and error records lose the person", async () => {
    const { eraseAccount } = await import("@/lib/account-erasure");
    const r = await eraseAccount("u1", "Asha@Example.com");
    expect(r).toEqual({ buildJobs: 2, buildVersions: 3, deployments: 1, activity: 4, logins: 5, requests: 1 });
    const order = ops();
    expect(order.at(-1)).toBe("user.delete");
    expect(m.calls.find((c) => c.op === "buildEvent.deleteMany")!.args).toEqual({ where: { jobId: { in: ["j1", "j2"] } } });
    expect(m.calls.find((c) => c.op === "loginEvent.deleteMany")!.args).toEqual({ where: { OR: [{ userId: "u1" }, { email: "Asha@Example.com" }, { email: "asha@example.com" }] } });
    expect(m.calls.find((c) => c.op === "aiCallLog.updateMany")!.args).toEqual({ where: { userId: "u1" }, data: { userId: null } });
    expect(m.calls.find((c) => c.op === "errorLog.updateMany")!.args).toEqual({ where: { userId: "u1" }, data: { userId: null } });
    expect(order.some((o) => o.startsWith("razorpayPayment"))).toBe(false);
  });
  it("old activity and sign-in logs go after 180 days (or the setting), error reports after a year", async () => {
    const { prunePersonalData } = await import("@/lib/retention");
    const now = new Date("2026-12-22T00:00:00Z");
    const r = await prunePersonalData(now, {});
    expect(r).toMatchObject({ days: 180, activity: 4, logins: 5, errors: 2 });
    const cutoff = (m.calls.find((c) => c.op === "userActivity.deleteMany")!.args as { where: { createdAt: { lt: Date } } }).where.createdAt.lt;
    expect(cutoff.toISOString()).toBe("2026-06-25T00:00:00.000Z");
    expect(m.calls.find((c) => c.op === "loginEvent.deleteMany")!.args).toEqual({ where: { createdAt: { lt: cutoff } } });
    expect((m.calls.find((c) => c.op === "errorLog.deleteMany")!.args as { where: { lastSeenAt: { lt: Date } } }).where.lastSeenAt.lt.toISOString()).toBe("2025-12-22T00:00:00.000Z");
    expect(activityRetentionDays({ ACTIVITY_RETENTION_DAYS: "30" })).toBe(30);
    expect(activityRetentionDays({ ACTIVITY_RETENTION_DAYS: "5" })).toBe(180);
    expect(activityRetentionDays({ ACTIVITY_RETENTION_DAYS: "abc" })).toBe(180);
    expect(fs.readFileSync("app/api/debug/run/route.ts", "utf8")).toContain("await prunePersonalData()");
  });
});

describe("the pages say what the law asks for", () => {
  it("the Privacy Notice covers collection, purposes, recipients, retention, rights, the Board, children and the grievance officer", async () => {
    vi.stubEnv("LEGAL_NAME", "Build_Core Technologies");
    vi.stubEnv("BUSINESS_ADDRESS", "12 MG Road, Bengaluru");
    vi.stubEnv("CONTACT_EMAIL", "support@buildcore.com");
    vi.stubEnv("GRIEVANCE_OFFICER_NAME", "Sunanya Goswami");
    vi.stubEnv("ACTIVITY_RETENTION_DAYS", "90");
    const Privacy = (await import("@/app/privacy/page")).default;
    const html = renderToString(createElement(Privacy));
    expect(html).toMatch(/Complain<\/strong> to our Grievance Officer, and if you are not satisfied, to the Data Protection Board of India/);
    for (const s of ["What we collect", "Why we use it", "Who receives it", "Data outside India", "How long we keep it", "Your rights", "Withdraw consent", "Nominate", "Data Protection Board of India", "18 or older", "Sunanya Goswami", "support@buildcore.com", "12 MG Road, Bengaluru", "90<!-- --> days", "do not use your content to train", "children or health"]) {
      expect(html, s).toContain(s);
    }
  });
  it("the Terms no longer take an irrevocable training licence, and name the business, the grievance officer and the law", async () => {
    vi.stubEnv("LEGAL_NAME", "Build_Core Technologies");
    const Terms = (await import("@/app/terms/page")).default;
    const html = renderToString(createElement(Terms));
    expect(html).not.toMatch(/irrevocable|perpetual|non-refundable/i);
    for (const s of ["Build_Core Technologies", "Grievance Officer", "laws of India", "only if you agree", "18 years or older", "returned to your balance automatically"]) expect(html, s).toContain(s);
  });
  it("the consent page ticks nothing for the person and keeps the button off until the required boxes are ticked", async () => {
    const Consent = (await import("@/app/terms-consent/page")).default;
    const html = renderToString(createElement(Consent));
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).not.toMatch(/type="checkbox"[^>]*checked/);
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("Optional:");
    expect([canContinue({ terms: true, adult: true }), canContinue({ terms: true, adult: false }), canContinue({ terms: false, adult: true }), canContinue({ terms: true, adult: true, loading: true })]).toEqual([true, false, false, false]);
    expect(fs.readFileSync("app/terms-consent/page.tsx", "utf8")).toContain("const ready = canContinue({ terms, adult, loading });");
    for (const f of ["components/Landing.tsx", "components/GoogleLoginButton.tsx"]) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/training/i);
  });
});
