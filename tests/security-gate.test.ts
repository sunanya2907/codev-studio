import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateAudit, staleAllowlistEntries, AUDIT_ALLOWLIST, type AllowEntry } from "@/lib/build/security/audit";
import { securitySummary } from "@/lib/build/security/gate";
import { blockingSecrets, scanSecrets } from "@/lib/build/security/secrets";
import type { RunnerReport, SecurityReport } from "@/lib/build/verify-types";
import { summarizeAudit } from "../sandbox/probes.mjs";
import { sampleProject } from "../scripts/sample-project";
import { FAKE } from "./fixtures/fake-secrets";

const f = (path: string, content: string) => ({ path, content });
const scan = (content: string, path = "app/page.tsx") => scanSecrets([f(path, content)]);

describe("secret scan: real leaks are found", () => {
  const cases: [string, string, () => string, string][] = [
    ["google-api-key", "high", () => `const key = "${FAKE.googleApiKey()}";`, "AIza..."],
    ["stripe-live", "critical", () => `const stripe = new Stripe("${FAKE.stripeLive()}");`, "sk_l..."],
    ["razorpay-live", "critical", () => `const id = "${FAKE.razorpayLive()}";`, "rzp_..."],
    ["webhook-secret", "high", () => `const whsec = "${FAKE.webhookSecret()}";`, "whse..."],
    ["github-token", "high", () => `const t = "${FAKE.githubToken()}";`, "ghp_..."],
    ["aws-access-key", "critical", () => `const k = "${FAKE.awsAccessKey()}";`, "AKIA..."],
    ["private-key", "critical", () => "const pem = `" + FAKE.privateKeyHeader() + "\nMIIE...`;", "----..."],
    ["ai-api-key", "high", () => `const openai = "${FAKE.aiApiKey()}";`, "sk-p..."],
    ["jwt", "high", () => `const token = "${FAKE.jwt()}";`, "eyJh..."],
    ["database-url", "high", () => `const url = "${FAKE.databaseUrl()}";`, "Xk29..."],
    ["named-secret", "high", () => `const SESSION_SECRET = "${FAKE.sessionSecretValue()}";`, "n3Fq..."],
    ["named-secret", "high", () => `export const config = { apiKey: "${FAKE.hexApiKeyValue()}" };`, "9fa8..."],
  ];
  for (const [rule, severity, code, masked] of cases) {
    it(`${rule}`, () => {
      const hits = scan(code());
      const hit = hits.find((h) => h.rule === rule);
      expect(hit, JSON.stringify(hits)).toBeTruthy();
      expect(hit).toMatchObject({ severity, file: "app/page.tsx", line: 1, masked });
      expect(hit!.message).toContain("process.env");
    });
  }

  it("never repeats the secret in full", () => {
    const secret = FAKE.stripeLive();
    const text = JSON.stringify(scan(`const s = "${secret}";`));
    expect(text).not.toContain(secret);
    expect(text).not.toContain(secret.slice(0, 12));
  });

  it("reports the right line", () => {
    expect(scan(`line one\nline two\nconst k = "${FAKE.googleApiKey()}";\n`)[0].line).toBe(3);
  });

  it("test keys are reported but not blocking", () => {
    const hits = scan(`const a = "${FAKE.stripeTest()}"; const b = "${FAKE.razorpayTest()}";`);
    expect(hits.map((h) => h.severity)).toEqual(["medium", "medium"]);
    expect(blockingSecrets(hits)).toEqual([]);
  });
});

describe("secret scan: normal code is left alone", () => {
  const clean = [
    'const key = process.env.GEMINI_API_KEY;',
    'const secret = process.env.SESSION_SECRET ?? "";',
    'const SESSION_SECRET = process.env.SESSION_SECRET || "dev-secret-change-me-please-123";',
    'const url = process.env.DATABASE_URL;',
    'const url = "postgresql://postgres:password@localhost:5432/app";',
    'const url = "postgresql://user:PASSWORD@db:5432/app";',
    'DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DB"',
    '<input type="password" placeholder="Your password" />',
    'const label = "Enter your secret passphrase to continue";',
    'const apiKey = "your_api_key_here_please_replace";',
    'const token = "xxxxxxxxxxxxxxxxxxxxxxxx";',
    'const resetTokenPath = "/api/auth/reset-password/token";',
    'const path = "components/ForgotPassword/index";',
    'passwordHash: await bcrypt.hash(password, 10),',
    'const tokenName = "session-token-name-long";',
  ];
  for (const code of clean) it(`ignores: ${code.slice(0, 60)}`, () => expect(scan(code)).toEqual([]));

  it("skips documentation, the example env file and tests", () => {
    const secret = `const k = "${FAKE.stripeLive()}";`;
    expect(scanSecrets([f("README.md", secret), f(".env.example", secret), f("lib/x.test.ts", secret), f("package-lock.json", secret)])).toEqual([]);
  });

  it("a complete REAL generated project (platform templates included) has no findings: the scan must never block a normal build", () => {
    const files = sampleProject("good").files;
    expect(files.length).toBeGreaterThan(30);
    expect(scanSecrets(files)).toEqual([]);
  });
});

const AUDIT = summarizeAudit(JSON.parse(readFileSync("tests/fixtures/npm-audit-scaffold.json", "utf8"))) as NonNullable<SecurityReport["audit"]>;
const NOW = new Date("2026-12-12T00:00:00Z");

describe("dependency audit verdict", () => {
  it("with the project's own allowlist, today's REAL advisories of the pinned scaffold are accepted, none blocks", () => {
    const v = evaluateAudit(AUDIT, AUDIT_ALLOWLIST, NOW);
    expect(v.blocking).toEqual([]);
    expect(v.accepted.map((a) => a.id).sort()).toEqual(expect.arrayContaining(["GHSA-mrhx-c7xc-m3w5"]));
    for (const a of v.accepted) expect(a.reason.length).toBeGreaterThan(40);
  });

  it("every allowlist entry says why, what mitigates it, and when to look again", () => {
    for (const e of AUDIT_ALLOWLIST) {
      expect(e.id).toMatch(/^GHSA-/);
      expect(e.reason.length).toBeGreaterThan(40);
      expect(e.mitigation?.length ?? 0).toBeGreaterThan(20);
      expect(new Date(e.reviewBy).getTime()).toBeGreaterThan(Date.parse("2026-12-01"));
    }
  });

  it("an advisory that is NOT on the list blocks", () => {
    const v = evaluateAudit(AUDIT, [], NOW);
    expect(v.blocking.length).toBeGreaterThanOrEqual(2);
    expect(v.blocking[0].why).toMatch(/not on the accepted list/);
  });

  it("an expired acceptance blocks again", () => {
    const expired: AllowEntry[] = AUDIT_ALLOWLIST.map((e) => ({ ...e, reviewBy: "2026-01-01" }));
    const v = evaluateAudit(AUDIT, expired, NOW);
    expect(v.blocking.length).toBeGreaterThan(0);
    expect(v.blocking[0].why).toMatch(/expired on 2026-01-01/);
  });

  it("moderate and low advisories never block, and a missing audit is not an accusation", () => {
    const only: SecurityReport["audit"] = { counts: { critical: 0, high: 0, moderate: 1, low: 1 }, findings: [{ package: "x", id: "GHSA-aaaa-bbbb-cccc", severity: "moderate", title: "t", range: "<1", url: "u", directDependency: true }] };
    expect(evaluateAudit(only, [], NOW).blocking).toEqual([]);
    expect(evaluateAudit(null, [], NOW)).toMatchObject({ blocking: [], accepted: [] });
  });

  it("an entry for the same id but another package does not accept it", () => {
    const audit: SecurityReport["audit"] = { counts: { critical: 0, high: 1, moderate: 0, low: 0 }, findings: [{ package: "left-pad", id: "GHSA-mrhx-c7xc-m3w5", severity: "high", title: "t", range: "<1", url: "u", directDependency: true }] };
    expect(evaluateAudit(audit, AUDIT_ALLOWLIST, NOW).blocking).toHaveLength(1);
  });

  it("lists allowlist entries that no longer match anything (so the list does not grow forever)", () => {
    expect(staleAllowlistEntries({ counts: { critical: 0, high: 0, moderate: 0, low: 0 }, findings: [] }, AUDIT_ALLOWLIST).length).toBe(AUDIT_ALLOWLIST.length);
    expect(staleAllowlistEntries(AUDIT, AUDIT_ALLOWLIST).map((e) => e.id)).toEqual([]);
  });
});

describe("security gate", () => {
  const base = (over: Partial<SecurityReport> = {}): RunnerReport => ({
    version: 1, ok: true, degraded: false, durationMs: 1, node: "v22", files: 1, steps: [], pages: [],
    security: { probes: [{ id: "csrf", title: "CSRF", severity: "high", status: "pass" }, { id: "cors", title: "CORS", severity: "high", status: "skip" }, { id: "headers", title: "Headers", severity: "medium", status: "fail", evidence: "x" }], audit: AUDIT, ...over },
  });

  it("a clean build (accepted advisories, medium warnings) is not blocked", () => {
    const s = securitySummary(base(), [], AUDIT_ALLOWLIST, NOW);
    expect(s.blocked).toBe(false);
    expect(s.reasons).toEqual([]);
    expect(s.probes).toEqual({ passed: 1, failed: 1, skipped: 1, warnings: ["headers"] });
    expect(s.audit).toMatchObject({ blocking: 0 });
    expect(s.audit!.accepted).toBeGreaterThan(0);
  });

  it("a failing high probe, a hardcoded secret, or a new advisory each block, with a reason", () => {
    const probeFail = securitySummary(base({ probes: [{ id: "admin-access", title: "Admin API routes need a real admin session", severity: "critical", status: "fail", route: "/api/admin/users" }], audit: AUDIT }), [], AUDIT_ALLOWLIST, NOW);
    expect(probeFail).toMatchObject({ blocked: true, reasons: ["[critical] Admin API routes need a real admin session (/api/admin/users)"] });

    const secret = securitySummary(base(), scan(`const k = "${FAKE.googleApiKey()}";`), AUDIT_ALLOWLIST, NOW);
    expect(secret.blocked).toBe(true);
    expect(secret.reasons[0]).toMatch(/Hardcoded secret in app\/page\.tsx:1 \(google-api-key\)/);

    const advisory = securitySummary(base(), [], [], NOW);
    expect(advisory.blocked).toBe(true);
    expect(advisory.reasons.join(" ")).toMatch(/Dependency zod GHSA-mrhx-c7xc-m3w5/);
  });

  it("a build that was never security-tested is blocked (absence of proof is not a pass)", () => {
    const s = securitySummary({ ...base(), security: undefined }, [], AUDIT_ALLOWLIST, NOW);
    expect(s.blocked).toBe(true);
    expect(s.reasons).toContain("The build was not security-tested (no probe results).");
    expect(securitySummary(null).blocked).toBe(true);
  });

  it("test keys are counted but do not block", () => {
    const s = securitySummary(base(), scan(`const a = "${FAKE.stripeTest()}";`), AUDIT_ALLOWLIST, NOW);
    expect(s.blocked).toBe(false);
    expect(s.secrets).toEqual({ blocking: 0, testKeys: 1 });
  });
});

describe("the gate on REAL sandbox reports", () => {
  const real = (n: string): RunnerReport => JSON.parse(readFileSync(`tests/fixtures/runner-reports/${n}.json`, "utf8"));

  it("the secure site: every probe that applies passed, the real audit is fully accepted, so it may be published", () => {
    const s = securitySummary(real("secure"), [], AUDIT_ALLOWLIST, new Date("2026-12-12"));
    expect(s.blocked, s.reasons.join(" | ")).toBe(false);
    expect(s.probes.failed).toBe(0);
    expect(s.probes.passed).toBeGreaterThanOrEqual(12);
    expect(s.audit).toMatchObject({ blocking: 0 });
    expect(s.audit!.accepted).toBeGreaterThanOrEqual(3);
  });

  it("each flawed site is blocked, and the reason names the flaw", () => {
    for (const [name, text] of [["sec-admin-open", /Admin API routes/], ["sec-login", /Password guessing/], ["sec-redirect", /Redirects cannot send/], ["sec-xss", /echoed as live HTML/], ["sec-leak", /password data/]] as const) {
      const s = securitySummary(real(name), [], AUDIT_ALLOWLIST, new Date("2026-12-12"));
      expect(s.blocked, name).toBe(true);
      expect(s.reasons.join(" "), name).toMatch(text);
    }
  });

  it("a report from before probes existed is blocked until it is re-checked", () => {
    expect(securitySummary(real("nodb"), [], AUDIT_ALLOWLIST).reasons).toContain("The build was not security-tested (no probe results).");
  });

  it("the audit in the real report is the same one the allowlist was written for", () => {
    expect(real("secure").security!.audit!.findings.map((f) => f.id)).toEqual(expect.arrayContaining(["GHSA-mrhx-c7xc-m3w5"]));
  });
});
