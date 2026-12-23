// Honest QA reports: a report never claims a check that did not run. Found while testing: a FAILED build showed
// "[x] Prisma SQL injection protection verified ... Ready for zero-config Vercel production build" (text the editor made up), and
// the editor's fallback said "[x] Production build checks passed" whenever a report was missing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  generate: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: m.auth }));
vi.mock("@/lib/db", () => ({ db: { generationHistory: { findFirst: m.findFirst, updateMany: m.updateMany } } }));
vi.mock("@/lib/debug-agent", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), generateText: m.generate }));

import { checkedSection, QA_BEFORE_FIRST_BUILD, QA_NOT_READY, qaPendingText, stripClaims } from "@/lib/qa-review";
import { qaPrompt } from "@/lib/agents";
import { POST } from "@/app/api/orchestrate/qa/route";

const root = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

describe("no made-up claims", () => {
  it("turns ticked checkboxes and check-mark emojis into plain bullets", () => {
    const ai = "# QA & Security Report\n- [x] Production build checks passed\n  * [X] Verified routes\n- [ ] Add rate limiting\n✅ Ready\n✔️ Secure";
    const out = stripClaims(ai);
    expect(out).not.toMatch(/\[[xX]\]|✅|✔/);
    expect(out).toContain("- Production build checks passed");
    expect(out).toContain("  * Verified routes");
    expect(out).toContain("- [ ] Add rate limiting"); // an open to-do stays a to-do
  });

  it("says what the automatic check really did, or 'Not verified'", () => {
    expect(checkedSection(null)).toMatch(/\*\*Not verified\.\*\* No automatic check result is stored/);
    expect(checkedSection({ status: "skipped" })).toMatch(/\*\*Not verified\.\*\* Verification was switched off/);
    expect(checkedSection({ status: "failed" })).toMatch(/\*\*Not verified\.\*\* This build did not pass/);
    const passed = checkedSection({ status: "passed", repairs: 2, checkedAt: "2026-12-23T01:00:00Z", journeys: { tested: true, passed: 9, failed: 0, skipped: 1 }, browser: { tested: false, passed: 0, failed: 0, skipped: 0 }, security: { probes: { passed: 14, failed: 0 }, blocked: false } });
    expect(passed).toContain("- Compiled, built and started: **passed** on 2026-12-23 (after 2 repair rounds).");
    expect(passed).toContain("- User journeys on the running site: 9 passed, 0 failed, 1 skipped.");
    expect(passed).toContain("- Browser checks: not run for this build.");
    expect(passed).toContain("- Security probes: 14 passed, 0 failed.");
    expect(passed).toContain("Only the lines above were tested by running the site.");
  });

  it("the editor never shows a made-up checklist: no '[x]' claims anywhere in the studio's pages", () => {
    const hits = [...walk(path.join(root, "app")), ...walk(path.join(root, "components"))]
      .filter((f) => /\.(tsx?|md)$/.test(f))
      .flatMap((f) => (/-\s\[x\]/i.test(fs.readFileSync(f, "utf8")) ? [path.relative(root, f)] : []));
    expect(hits).toEqual([]);
    const editor = read("app/orchestrate/EditorClient.tsx");
    expect(editor).toContain("qa: QA_BEFORE_FIRST_BUILD");
    expect(editor).toMatch(/data\.qa \|\|\s*QA_NOT_READY/);
    for (const t of [QA_NOT_READY, QA_BEFORE_FIRST_BUILD, qaPendingText()]) expect(t).not.toMatch(/\[x\]|passed|verified/i);
  });

  it("the reviewer is told it only read the code and must not tick anything", () => {
    expect(qaPrompt("s", "f", "b", "d")).toMatch(/You only READ the code; you did not run, build or test anything\. Never write ticked checkboxes/);
  });
});

describe("the QA route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.auth.mockResolvedValue({ user: { id: "u1" } });
    m.updateMany.mockResolvedValue({ count: 1 });
    m.generate.mockResolvedValue({ text: "# QA & Security Report\n## 1. Verdict\n- [x] Production build checks passed\n- [x] SQL injection protection verified\n## 3. Bugs\n- app/page.tsx: missing empty state", provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: false });
  });
  const row = (verification: string | null) => ({ id: "h1", prompt: "a bakery", spec: "## 5. Data Model", frontend: "=== FILE: app/page.tsx ===\nexport default function H() { return null; }", backend: "", database: "model User { id String @id }", qa: qaPendingText(), status: "DONE", verification });
  const call = async () => (await POST(new Request("http://x/api/orchestrate/qa", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ historyId: "h1" }) }))).json();

  it("an unverified build's report starts with 'Not verified' and keeps none of the AI's ticked claims", async () => {
    m.findFirst.mockResolvedValue(row(null));
    const { qa } = await call();
    expect(qa.startsWith("## What the automatic check really did\n**Not verified.**")).toBe(true);
    expect(qa).not.toMatch(/\[x\]/i);
    expect(qa).toContain("- Production build checks passed"); // the reviewer's words stay, as a plain bullet, below the real result
    expect(qa).toContain("app/page.tsx: missing empty state");
    expect(m.findFirst.mock.calls[0][0].select).toMatchObject({ verification: true });
  });

  it("a verified build's report starts with what the check really proved", async () => {
    m.findFirst.mockResolvedValue(row(JSON.stringify({ status: "passed", repairs: 1, checkedAt: "2026-12-23T00:00:00Z", journeys: { tested: true, passed: 7, failed: 0, skipped: 0, warnings: [] } })));
    const { qa } = await call();
    expect(qa).toMatch(/^## What the automatic check really did\n- Compiled, built and started: \*\*passed\*\* on 2026-12-23 \(after 1 repair round\)/);
    expect(qa).toContain("7 passed, 0 failed");
  });
});
