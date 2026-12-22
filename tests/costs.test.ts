// Phase 5c: cost per build (AI tokens + sandbox time) and error monitoring (alerts, every 500 reported).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    errorLog: { upsert: vi.fn(), updateMany: vi.fn() },
    buildVersion: { findUnique: vi.fn() },
  } as Record<string, Record<string, ReturnType<typeof vi.fn>>>,
}));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/build/job-runner", () => ({ runJob: vi.fn(async () => "BUILD"), failAbandonedJob: vi.fn() }));
vi.mock("@/lib/build/version-job", async (orig) => ({ ...(await orig<typeof import("@/lib/build/version-job")>()), runVersionJob: vi.fn(async () => "VERSION"), failAbandonedVersionJob: vi.fn() }));
vi.mock("@/lib/builds", () => ({ failBuild: vi.fn() }));

import { DEFAULT_PRICES, priceFor, priceTable, sandboxPricePerSecond, summarizeCosts, usdText } from "@/lib/costs";
import { currentCostScope, enterCostScope, withCostScope } from "@/lib/cost-scope";
import { meterSandbox } from "@/lib/build/metered-sandbox";
import { createRouter } from "@/lib/ai/router";
import { alertEmail, alertRecipients, sendErrorAlert } from "@/lib/error-alerts";
import { memoryLimitStore, setLimitStore } from "@/lib/rate-limit";
import type { Sandbox } from "@/lib/build/verify-types";

const day = (iso: string) => new Date(iso + "T12:00:00Z");
const call = (over: Partial<{ model: string; ok: boolean; tokensIn: number; tokensOut: number; ms: number; createdAt: Date }> = {}) => ({
  model: "claude-sonnet-5-5", ok: true, tokensIn: 1_000_000, tokensOut: 100_000, ms: 1000, createdAt: day("2026-12-20"), ...over,
});

beforeEach(() => setLimitStore(memoryLimitStore()));

describe("prices", () => {
  it("Gemini Flash: introductory price until 2026-12-31, standard from 2027-01-01", () => {
    expect(priceFor("gemini-3.8-flash", day("2026-12-31"), DEFAULT_PRICES)).toEqual({ in: 0.75, out: 3.75 });
    expect(priceFor("gemini-3.8-flash", day("2027-01-01"), DEFAULT_PRICES)).toEqual({ in: 1.5, out: 7.5 });
    expect(priceFor("gemini-3.7-flash", day("2027-06-01"), DEFAULT_PRICES)).toEqual({ in: 1.5, out: 7.5 });
    expect(priceFor("claude-sonnet-5-5", day("2026-12-20"), DEFAULT_PRICES)).toEqual({ in: 2, out: 10 });
    expect(priceFor("gemini-3.5-flash", day("2026-12-20"), DEFAULT_PRICES)).toBeNull(); // not guessed
  });

  it("AI_PRICES adds models and replaces every dated default; bad input is reported, not used", () => {
    const { prices, warnings } = priceTable({ AI_PRICES: JSON.stringify({ "gemini-3.8-flash": { in: 1, out: 5 }, "gpt-6-sol": { in: 2, out: 10 }, broken: { in: "x" } }) });
    expect(priceFor("gemini-3.8-flash", day("2027-02-01"), prices)).toEqual({ in: 1, out: 5 });
    expect(priceFor("gpt-6-sol", day("2026-12-20"), prices)).toEqual({ in: 2, out: 10 });
    expect(warnings).toEqual([expect.stringContaining("AI_PRICES.broken")]);
    expect(priceTable({ AI_PRICES: "{nope" }).warnings[0]).toMatch(/not valid JSON/);
    expect(priceTable({ AI_PRICES: "[1]" }).warnings[0]).toMatch(/JSON object/);
  });

  it("sandbox: Cloud Run 4 vCPU + 8 GiB by default; settings change it; local costs 0 unless priced", () => {
    expect(sandboxPricePerSecond("cloudrun")).toBeCloseTo(4 * 0.000018 + 8 * 0.000002, 12);
    expect(sandboxPricePerSecond("cloudrun", { SANDBOX_VCPU: "2", SANDBOX_MEMORY_GIB: "4", SANDBOX_PRICE_VCPU_SECOND: "0.0000216", SANDBOX_PRICE_GIB_SECOND: "0.0000024" })).toBeCloseTo(2 * 0.0000216 + 4 * 0.0000024, 12);
    expect(sandboxPricePerSecond("cloudrun", { SANDBOX_VCPU: "nonsense" })).toBeCloseTo(4 * 0.000018 + 8 * 0.000002, 12);
    expect(sandboxPricePerSecond("local")).toBe(0);
    expect(sandboxPricePerSecond("local", { SANDBOX_LOCAL_COST_PER_MINUTE: "0.06" })).toBeCloseTo(0.001, 12);
  });
});

describe("summarizeCosts", () => {
  it("prices tokens and sandbox time; unknown models are counted but kept out of the money", () => {
    const s = summarizeCosts(
      [call(), call({ model: "gemini-3.8-flash", tokensIn: 2_000_000, tokensOut: 1_000_000 }), call({ model: "gemini-3.5-flash", tokensIn: 500, tokensOut: 500 }), call({ ok: false, tokensIn: 0, tokensOut: 0 })],
      [{ mode: "cloudrun", ms: 600_000, ok: true, createdAt: day("2026-12-20") }, { mode: "cloudrun", ms: 60_000, ok: false, createdAt: day("2026-12-20") }]
    );
    // Sonnet: 1M in * $2 + 0.1M out * $10 = $3; Gemini 3.8 (December): 2M * 0.75 + 1M * 3.75 = $5.25
    expect(s.ai.usd).toBeCloseTo(8.25, 6);
    expect(s.ai.calls).toBe(4);
    expect(s.ai.failed).toBe(1);
    expect(s.ai.unpricedModels).toEqual(["gemini-3.5-flash"]);
    expect(s.ai.unpricedTokens).toBe(1000);
    // 660 s * $0.000088 (4 vCPU * $0.000018 + 8 GiB * $0.000002 per second)
    expect(s.sandbox).toMatchObject({ runs: 2, failed: 1, ms: 660_000 });
    expect(s.sandbox.usd).toBeCloseTo(0.05808, 6);
    expect(s.totalUsd).toBeCloseTo(8.30808, 6);
    expect(s.byModel.find((m) => m.model === "gemini-3.5-flash")?.usd).toBeNull();
  });

  it("the same tokens cost twice as much on Gemini Flash after the introductory price ends", () => {
    const before = summarizeCosts([call({ model: "gemini-3.8-flash", createdAt: day("2026-12-31") })], []);
    const after = summarizeCosts([call({ model: "gemini-3.8-flash", createdAt: day("2027-01-01") })], []);
    expect(after.ai.usd).toBeCloseTo(before.ai.usd * 2, 9);
  });

  it("money is shown readably", () => {
    expect(usdText(0)).toBe("$0");
    expect(usdText(0.0042)).toBe("$0.0042");
    expect(usdText(0.123)).toBe("$0.123");
    expect(usdText(12.5)).toBe("$12.50");
  });
});

describe("every AI call and sandbox run knows its build", () => {
  it("the scope follows awaits, nests, and does not leak into other work", async () => {
    const seen: unknown[] = [];
    await Promise.all([
      withCostScope({ historyId: "h1", jobId: "j1" }, async () => {
        await new Promise((r) => setTimeout(r, 5));
        seen.push(currentCostScope());
        await withCostScope({ jobId: "j2" }, async () => seen.push(currentCostScope()));
      }),
      withCostScope({ historyId: "h2" }, async () => {
        await new Promise((r) => setTimeout(r, 1));
        seen.push(currentCostScope());
      }),
    ]);
    expect(seen).toEqual(expect.arrayContaining([{ historyId: "h1", jobId: "j1" }, { historyId: "h1", jobId: "j2" }, { historyId: "h2" }]));
    expect(currentCostScope()).toEqual({});
  });

  it("a web request tagged with its build does not tag other requests", async () => {
    // like the routes: the request body is read (an await) before the build is known
    const a = (async () => {
      await Promise.resolve();
      enterCostScope({ historyId: "web-1" });
      await new Promise((r) => setTimeout(r, 5));
      return currentCostScope();
    })();
    const b = (async () => {
      await new Promise((r) => setTimeout(r, 1));
      return currentCostScope();
    })();
    expect(await a).toEqual({ historyId: "web-1" });
    expect(await b).toEqual({});
  });

  it("the AI router reports each call from inside the caller's scope (lib/ai/index.ts stores it with the call)", async () => {
    const scopes: unknown[] = [];
    const router = createRouter({
      adapters: [{ id: "gemini", configured: () => true, call: async () => ({ text: "ok", tokensIn: 10, tokensOut: 5, finishReason: "STOP", firstTokenMs: 1, truncated: false }) }],
      env: () => ({ GEMINI_API_KEY: "x", AI_ROUTING: JSON.stringify({ default: ["gemini:gemini-3.8-flash"] }) }),
      onCall: () => void scopes.push(currentCostScope()),
      log: { log() {}, warn() {}, error() {} },
    });
    await withCostScope({ historyId: "h9", jobId: "j9" }, () => router.generateText("hi"));
    expect(scopes).toEqual([{ historyId: "h9", jobId: "j9" }]);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("lib/ai/index.ts", "utf8")).toMatch(/historyId: scope\.historyId, jobId: scope\.jobId/);
  });

  it("the sandbox is timed; a sandbox failure is recorded and still thrown; a broken recorder never breaks a build", async () => {
    let t = 1000;
    const report = { version: 1, ok: true } as never;
    const inner: Sandbox = { name: "fake", requiresDatabase: true, verify: vi.fn(async () => { t += 42_000; return report; }) };
    const records: unknown[] = [];
    const metered = meterSandbox(inner, "cloudrun", (r) => void records.push(r), () => t);
    expect(metered.name).toBe("fake");
    expect(await withCostScope({ historyId: "h1", jobId: "j1" }, () => metered.verify({} as never))).toBe(report);
    expect(records).toEqual([{ mode: "cloudrun", ms: 42_000, ok: true, scope: { historyId: "h1", jobId: "j1" } }]);

    const failing = meterSandbox({ ...inner, verify: async () => { t += 5; throw new Error("bucket down"); } }, "cloudrun", (r) => void records.push(r), () => t);
    await expect(failing.verify({} as never)).rejects.toThrow("bucket down");
    expect(records[1]).toMatchObject({ ok: false, ms: 5, error: "bucket down" });

    const brokenRecorder = meterSandbox(inner, "local", () => { throw new Error("db down"); }, () => t);
    expect(await brokenRecorder.verify({} as never)).toBe(report);
  });

  it("a build job is tagged with its build; a customization check with the build its version belongs to", async () => {
    const { costScopeOf, dispatch } = await import("@/lib/build/worker-deps");
    const job = (kind: string, historyId = "x") => ({ id: "job1", userId: "u", historyId, kind }) as never;
    expect(await costScopeOf(job("BUILD", "h1"))).toEqual({ jobId: "job1", historyId: "h1" });
    expect(await costScopeOf(job("VERIFY_VERSION", "v1"), async (v) => (v === "v1" ? "h7" : null))).toEqual({ jobId: "job1", historyId: "h7" });
    expect(await costScopeOf(job("VERIFY_VERSION", "v1"), async () => { throw new Error("db"); })).toEqual({ jobId: "job1", historyId: null });

    const jr = await import("@/lib/build/job-runner");
    let inside: unknown = null;
    vi.mocked(jr.runJob).mockImplementationOnce(async () => { inside = currentCostScope(); return "DONE"; });
    const d = dispatch({} as never, {} as never, async () => ({ jobId: "job1", historyId: "h1" }));
    expect(await d.runJob(job("BUILD", "h1"))).toBe("DONE");
    expect(inside).toEqual({ jobId: "job1", historyId: "h1" });
  });
});

describe("the cost report", () => {
  it("splits the first build from later changes, and counts work not tied to a build", async () => {
    vi.doMock("server-only", () => ({}));
    const { costReport } = await import("@/lib/build-costs");
    const at = new Date("2026-12-20T10:00:00Z");
    const b = (id: string, status: string, repairs: number | null) => ({ id, userId: "u1", prompt: `shop ${id}`, status, cost: 1, createdAt: at, verification: repairs === null ? null : JSON.stringify({ repairs }) });
    const c = (historyId: string | null, jobId: string | null, tokensOut: number, purpose = "build") => ({ ...call({ tokensIn: 0, tokensOut, createdAt: at }), historyId, jobId, purpose });
    const r = costReport({
      days: 7,
      today: at,
      builds: [b("h1", "DONE", 2), b("h2", "DONE", 0), b("h3", "FAILED", null)],
      buildJobs: new Map([["h1", "j1"], ["h2", "j2"], ["h3", "j3"]]),
      calls: [c("h1", "j1", 100_000), c("h1", "j-custom", 50_000, "customize"), c("h2", "j2", 300_000), c(null, null, 1_000_000, "clarify")],
      runs: [{ mode: "cloudrun", ms: 120_000, ok: true, createdAt: at, historyId: "h1", jobId: "j1" }],
    });
    const h1 = r.builds.find((x) => x.id === "h1")!;
    expect(h1.build.ai.usd).toBeCloseTo(1, 6); // 0.1M out * $10
    expect(h1.later.ai.usd).toBeCloseTo(0.5, 6);
    expect(h1.build.sandbox.usd).toBeCloseTo(120 * 0.000088, 9);
    expect(h1.total.totalUsd).toBeCloseTo(1.5 + 0.01056, 6);
    expect(h1.repairs).toBe(2);
    expect(r.notTiedToBuild.ai.usd).toBeCloseTo(10, 6);
    expect(r.byPurpose[0]).toMatchObject({ purpose: "clarify", calls: 1 });
    expect(r.byPurpose.find((p) => p.purpose === "builds")?.calls).toBe(3);
    expect(r.averages.doneBuilds).toBe(2);
    expect(r.averages.avgBuildUsd).toBeCloseTo((1.01056 + 3) / 2, 6);
    expect(r.averages.medianBuildUsd).toBeCloseTo((1.01056 + 3) / 2, 6);
    expect(r.averages.avgRepairs).toBe(1);
    expect(r.series).toHaveLength(7);
    expect(r.series[6].usd).toBeCloseTo(r.period.totalUsd, 6);
  });
});

describe("error alerts", () => {
  const env = { EMAIL_SERVER: "smtp://x", EMAIL_FROM: "Build_Core <a@b.co>", ADMIN_EMAILS: "Boss@x.com, bad-address", AUTH_URL: "https://studio.example/" };

  it("go to ADMIN_EMAILS (or ERROR_ALERT_EMAILS) only when email is set up and alerts are not off", () => {
    expect(alertRecipients(env)).toEqual(["boss@x.com"]);
    expect(alertRecipients({ ...env, ERROR_ALERT_EMAILS: "ops@x.com" })).toEqual(["ops@x.com"]);
    expect(alertRecipients({ ...env, EMAIL_SERVER: "" })).toEqual([]);
    expect(alertRecipients({ ...env, ERROR_ALERTS: "off" })).toEqual([]);
  });

  it("say what happened and where to look", () => {
    const m = alertEmail({ kind: "new", source: "server", message: "TypeError: x is undefined\n at foo", route: "/api/history", count: 1 }, env);
    expect(m.subject).toBe("[Build_Core] New error: TypeError: x is undefined");
    expect(m.text).toContain("/api/history");
    expect(m.text).toContain("https://studio.example/admin/debug");
    expect(alertEmail({ kind: "back", source: "client", message: "boom", count: 9 }, env).text).toContain("Seen 9 times");
  });

  it("at most ERROR_ALERTS_PER_HOUR emails; a failing mail server never throws", async () => {
    const send = vi.fn(async () => {});
    const a = { kind: "new" as const, source: "server", message: "m", count: 1 };
    for (let i = 0; i < 3; i++) expect(await sendErrorAlert(a, { env: { ...env, ERROR_ALERTS_PER_HOUR: "2" }, send })).toBe(i < 2);
    expect(send).toHaveBeenCalledTimes(2);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await sendErrorAlert(a, { env, send: async () => { throw new Error("smtp down"); } })).toBe(false);
    expect(await sendErrorAlert(a, { env: { ...env, ERROR_ALERTS: "off" }, send })).toBe(false);
  });

  it("reportError alerts on a new error and on a regression, never on a repeat", async () => {
    vi.doMock("@/lib/error-alerts", () => ({ sendErrorAlert: vi.fn(async () => true) }));
    vi.resetModules();
    const { reportError } = await import("@/lib/debug-agent");
    const alerts = await import("@/lib/error-alerts");
    const send = vi.mocked(alerts.sendErrorAlert);
    const upsert = dbMock.errorLog.upsert;
    const reopen = dbMock.errorLog.updateMany;

    upsert.mockResolvedValueOnce({ count: 1, route: "/api/a" });
    reopen.mockResolvedValueOnce({ count: 0 });
    await reportError(new Error("first bug"), { source: "server", route: "/api/a" });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "new", message: "first bug", route: "/api/a" }));

    upsert.mockResolvedValueOnce({ count: 7, route: "/api/b" });
    reopen.mockResolvedValueOnce({ count: 0 });
    await reportError(new Error("old bug"), { source: "server" });
    expect(send).toHaveBeenCalledTimes(1);

    upsert.mockResolvedValueOnce({ count: 8, route: "/api/c" });
    reopen.mockResolvedValueOnce({ count: 1 });
    await reportError(new Error("fixed bug"), { source: "server" });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "back", count: 8 }));
    vi.doUnmock("@/lib/error-alerts");
  });
});

describe("no silent server errors", () => {
  it("every /api route that answers 500 from a caught error also reports it to /admin/debug", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files = (readdirSync("app/api", { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => join("app/api", f));
    const silent = files.filter((f) => {
      const s = readFileSync(f, "utf8");
      return /catch[\s\S]{0,400}status: 500/.test(s) && !/reportError\(/.test(s);
    });
    expect(silent).toEqual([]);
  });
});
