// The parts of the browser checks that need no browser: the severity rule, the screenshot limits, what the studio makes of a
// report, the gate, the report-only switch, and the markers in the prompts. The browser itself: tests/browser-real.test.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { addShot, fieldValue, finding, MAX_SHOT_CHARS, MAX_SHOTS, pageRoutes, runBrowser, usesMarker, type Shot } from "../sandbox/browser.mjs";
import { browserEnforced, browserMarkdown, browserSummary, cappedShots, withoutShots } from "@/lib/build/browser";
import { browserErrors, parseReport } from "@/lib/build/error-parser";
import { securitySummary } from "@/lib/build/security/gate";
import type { BrowserCheck, RunnerReport } from "@/lib/build/verify-types";
import { applyQualityFrontend, SHOP_RULES, UX_RULES } from "@/lib/quality";
import { createLocalSandbox } from "@/lib/sandbox/local";
import { BROWSER_VARIANTS, EXPECTED_FAILURE, shopProject } from "../scripts/shop-project";

const files = shopProject("shop").files;
const paths = files.map((f) => f.path);
const NOW = new Date("2026-12-01");
const PNG = "iVBORw0KGgo" + "A".repeat(50);
const check = (over: Partial<BrowserCheck> = {}): BrowserCheck => ({ id: "cart-keep", title: "Items stay in the cart", severity: "high", status: "fail", route: "/cart", evidence: "The item is gone.", group: "browser", ...over });
const report = (over: Partial<RunnerReport> = {}): RunnerReport => ({
  version: 1, ok: true, degraded: false, durationMs: 1, node: "v22", files: 1, pages: [],
  steps: [{ name: "db-push", status: "ok", ms: 1, output: "" }],
  security: { probes: [], audit: null },
  journeys: [{ id: "login", title: "Login", severity: "high", status: "pass" }],
  browserCapable: true, browserEnforced: true, browser: [check({ status: "pass" })],
  ...over,
});
const browserReasons = (r: RunnerReport) => securitySummary(r, [], [], NOW).reasons.filter((x) => /browser/i.test(x));

describe("the severity rule: wording must never cost a repair round", () => {
  it("found by marker: the failure keeps its severity", () => {
    expect(finding({ id: "a", title: "t", severity: "high", status: "fail", evidence: "broken" })).toEqual({ id: "a", title: "t", severity: "high", status: "fail", evidence: "broken", group: "browser" });
  });
  it("found by text: at most medium, and the evidence says which marker was missing", () => {
    const f = finding({ id: "a", title: "t", severity: "high", status: "fail", evidence: "broken", weak: ["data-cart-add", "data-cart-add"] });
    expect(f.severity).toBe("medium");
    expect(f.evidence).toBe("broken (no data-cart-add marker; found by text)");
    expect(browserErrors([f], paths)).toEqual([]); // so it never reaches the Fixer
  });
  it("a pass or a skip is not changed by a missing marker", () => {
    expect(finding({ id: "a", title: "t", severity: "high", status: "pass", weak: ["data-cart-add"] })).toMatchObject({ severity: "high", status: "pass" });
  });
  it("the platform's own components do not count as 'the site uses markers'", () => {
    const shell = [{ path: "components/AuthShell.tsx", content: "<button data-close>" }];
    expect(usesMarker(shell, "data-close")).toBe(false);
    expect(usesMarker([...shell, { path: "components/Modal.tsx", content: "<button data-close>" }], "data-close")).toBe(true);
    expect(usesMarker([{ path: "SRS.md", content: "data-close" }], "data-close")).toBe(false);
  });
});

describe("markers: what the prompts ask for is what the browser looks for", () => {
  const MARKERS = ["data-cart-add", "data-cart-count", "data-cart-line", "data-cart-qty", "data-cart-remove", "data-checkout-submit", "data-close"];
  it("SHOP_RULES and UX_RULES name every marker", () => {
    for (const m of MARKERS) expect(SHOP_RULES, m).toContain(m);
    expect(UX_RULES).toContain("data-close");
  });
  it("the platform's AuthShell has them, and the reference shop uses every one", () => {
    const shell = applyQualityFrontend("=== FILE: app/login/page.tsx ===\nexport default function L() { return <p>x</p>; }\n", false);
    expect(shell).toMatch(/data-back/);
    expect(shell).toMatch(/data-close/);
    const unmarked = shopProject("shop-unmarked").files;
    for (const m of MARKERS) expect([usesMarker(files, m), usesMarker(unmarked, m)], m).toEqual([true, false]);
  });
});

describe("helpers of the tester", () => {
  it("page routes: groups are dropped, dynamic segments kept, API files ignored", () => {
    expect(pageRoutes(["app/page.tsx", "app/(shop)/cart/page.tsx", "app/products/[id]/page.tsx", "app/api/orders/route.ts", "app/@modal/x/page.tsx"].map((path) => ({ path, content: "" })))).toEqual(["/", "/cart", "/products/[id]"]);
  });
  it("form values are chosen from everything that names a field", () => {
    const ctx = { email: "a@example.com", name: "Ann", password: "pw" };
    const v = (label: string, type = "text") => fieldValue({ label, key: "", type }, ctx);
    expect([v("Email address"), v("Full name"), v("shipPhone"), v("PIN code"), v("City / Town"), v("State"), v("Street address"), v("", "password"), v("Landmark")]).toEqual(["a@example.com", "Ann", "9876543210", "560001", "Bengaluru", "Karnataka", "12 MG Road", "pw", "Second floor"]);
  });
  it("screenshots: at most 6, and about 400 KB together", () => {
    const shots: Shot[] = [];
    for (let i = 0; i < 9; i++) addShot(shots, { id: String(i), png: "x".repeat(10) });
    expect(shots).toHaveLength(MAX_SHOTS);
    const big: Shot[] = [];
    expect(addShot(big, { id: "a", png: "x".repeat(MAX_SHOT_CHARS - 5) })).toBe(true);
    expect(addShot(big, { id: "b", png: "x".repeat(10) })).toBe(false);
  });
  it("a machine without Chromium says so and invents no results", async () => {
    const before = process.env.RUNNER_PLAYWRIGHT;
    process.env.RUNNER_PLAYWRIGHT = "tests/no-such-folder";
    try {
      expect(await runBrowser({ base: "http://127.0.0.1:1", files })).toEqual({ available: false, reason: "no browser in this sandbox", browser: [], shots: [], proof: [] });
    } finally {
      if (before === undefined) delete process.env.RUNNER_PLAYWRIGHT;
      else process.env.RUNNER_PLAYWRIGHT = before;
    }
  });
  it("every page flaw has exactly one check that must catch it", () => {
    for (const v of BROWSER_VARIANTS) expect(EXPECTED_FAILURE[v], v).toHaveLength(1);
  });
});

describe("which browser program is started (RUNNER_BROWSER_CHANNEL)", () => {
  // a stand-in for playwright-core: it notes how it is called and answers with an error, so nothing is really started
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-fake-playwright-"));
  const pkg = path.join(dir, "node_modules", "playwright-core");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "index.js"), "exports.chromium = { launch: (o) => { globalThis.__bcLaunch.options = o; return Promise.reject(new Error(globalThis.__bcLaunch.error)); } };");
  const seen = globalThis as unknown as { __bcLaunch: { error: string; options?: { channel?: string; chromiumSandbox?: boolean } } };
  const start = (channel: string | undefined, error: string) => {
    vi.stubEnv("RUNNER_PLAYWRIGHT", dir);
    vi.stubEnv("RUNNER_BROWSER_CHANNEL", channel);
    vi.stubEnv("RUNNER_BROWSER_NO_SANDBOX", undefined);
    seen.__bcLaunch = { error };
    return runBrowser({ base: "http://127.0.0.1:1", files });
  };
  afterEach(() => void vi.unstubAllEnvs());
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("the downloaded one by default, the installed Edge or Chrome when asked; Chromium's own sandbox stays on", async () => {
    for (const [channel, used] of [[undefined, undefined], ["", undefined], ["msedge", "msedge"], [" chrome ", "chrome"]] as const) {
      await expect(start(channel, "stop here")).rejects.toThrow("stop here");
      expect(seen.__bcLaunch.options?.channel, String(channel)).toBe(used);
      expect(seen.__bcLaunch.options?.chromiumSandbox).toBe(true);
    }
  });
  it("a chosen browser that is not installed is an error that names the setting, not 'no browser here'", async () => {
    const wrong = "RUNNER_BROWSER_CHANNEL=msedge: this browser is not installed here";
    await expect(start("msedge", "browserType.launch: Chromium distribution 'msedge' is not found at C:\\x\\msedge.exe")).rejects.toThrow(wrong);
    await expect(start("msedge", 'browserType.launch: Unsupported chromium channel "msedge"')).rejects.toThrow(wrong);
  });
  it("without the setting a missing download still only means 'no browser in this sandbox'", async () => {
    expect(await start(undefined, "browserType.launch: Executable doesn't exist at C:\\x")).toMatchObject({ available: false, reason: "no browser in this sandbox" });
  });
});

describe("what the studio makes of the results", () => {
  const failedStep = { name: "browser", status: "failed" as const, ms: 1, output: "x" };

  it("a high failure becomes one Fixer error that points at the page file", () => {
    const errors = parseReport(report({ ok: false, steps: [failedStep], browser: [check(), check({ id: "cart-add-detail", route: "/products/[id]" }), check({ id: "m", severity: "medium" }), check({ id: "s", status: "skip" })] }), paths);
    expect(errors.map((e) => [e.step, e.code, e.file, e.fixable])).toEqual([["browser", "cart-keep", "app/cart/page.tsx", true], ["browser", "cart-add-detail", "app/products/[id]/page.tsx", true]]);
    expect(errors[0].message).toContain("The item is gone.");
  });

  it("summary and report section: counts, warnings, no table breakage", () => {
    const s = browserSummary(report({ browser: [check({ status: "pass" }), check({ id: "modal-close", severity: "medium", evidence: "a | b\nc" }), check({ id: "x", status: "skip" })] }))!;
    expect(s).toMatchObject({ tested: true, enforced: true, passed: 1, failed: 1, skipped: 1, warnings: ["modal-close"] });
    const rows = browserMarkdown(s).split("\n").filter((l) => l.startsWith("| "));
    expect(rows).toHaveLength(5);
    expect(rows.every((l) => l.split(" | ").length === 4)).toBe(true);
    expect(browserSummary(report({ browser: undefined }))).toBeNull(); // an older runner
    expect(browserMarkdown(browserSummary(report({ browser: [] })))).toMatch(/Not run/);
  });

  it("the gate: no results from a browser-capable runner with a database is not proof", () => {
    const missing = "The build was not browser-tested (no browser results).";
    expect(browserReasons(report())).toEqual([]);
    expect(browserReasons(report({ browser: undefined }))).toEqual([missing]);
    expect(browserReasons(report({ browser: [check({ status: "skip" })] }))).toEqual([missing]); // only skips proves nothing
    expect(browserReasons(report({ browserCapable: undefined, browser: undefined }))).toEqual([]); // an older image
    expect(browserReasons(report({ browserCapable: false, browser: [] }))).toEqual([]);
    expect(browserReasons(report({ steps: [], browser: [] }))).toEqual([]); // no database
  });

  it("the gate blocks on high failures, not on medium ones", () => {
    expect(browserReasons(report({ browser: [check()] }))).toEqual(["[high] Browser: Items stay in the cart (/cart)"]);
    expect(browserReasons(report({ browser: [check({ severity: "medium" })] }))).toEqual([]);
  });

  it("screenshots from the sandbox are not trusted: PNG only, 6 at most, 400 KB together", () => {
    const shot = (id: string, png = PNG) => ({ id, png });
    expect(cappedShots(undefined)).toEqual([]);
    expect(cappedShots([shot("bad", "<script>alert(1)</script>"), shot("ok")])).toEqual([shot("ok")]);
    expect(cappedShots(Array.from({ length: 9 }, (_, i) => shot(String(i))))).toHaveLength(6);
    const large = "iVBORw0KGgo" + "A".repeat(250_000);
    expect(cappedShots([shot("1", large), shot("2", large), shot("3")]).map((s) => s.id)).toEqual(["1", "3"]);
  });

  it("the list of builds never carries screenshots", () => {
    expect(JSON.parse(withoutShots(JSON.stringify({ status: "failed", browserShots: [{ id: "a", png: PNG }] }))!)).toEqual({ status: "failed" });
    expect(withoutShots('{"status":"passed"}')).toBe('{"status":"passed"}');
    expect(withoutShots(null)).toBeNull();
  });
});

describe("BROWSER_ENFORCE=0: report only", () => {
  it("only 0 switches it off", () => {
    expect([undefined, "1", "", "yes", "0", " 0 "].map((v) => browserEnforced({ BROWSER_ENFORCE: v }))).toEqual([true, true, true, true, false, false]);
  });
  it("a high failure does not block, and stays visible in the summary and the report", () => {
    const r = report({ browserEnforced: false, browser: [check()] });
    expect(browserReasons(r)).toEqual([]);
    expect(parseReport(r, paths)).toEqual([]);
    const s = browserSummary(r)!;
    expect(s).toMatchObject({ enforced: false, failed: 1, warnings: ["cart-keep"] });
    expect(browserMarkdown(s)).toMatch(/Report only \(BROWSER_ENFORCE=0\)/);
    expect(browserReasons(report({ browserEnforced: false, browser: [] }))).toEqual([]);
  });
  it("the switch reaches the runner inside the project file, and is absent by default", async () => {
    const sandbox = createLocalSandbox({ runnerPath: "tests/fixtures/fake-runners/checks.mjs", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
    const seen = async (over: object) => (await sandbox.verify({ files: [{ path: "a", content: "x" }], round: 0, ...over })).steps[0].output;
    expect(await seen({})).toBe("undefined");
    expect(await seen({ browserEnforce: false })).toBe('{"browserEnforce":false}');
  });
});
