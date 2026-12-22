// Phase 4a wiring: the India pack (lib/india-pack.ts) reaches the agents and the generated website, and stays in it after a change
// (customize), a page written later (complete) and a Fixer round. Plain code, a scripted AI and stand-ins for sign-in and the
// database: no network, no real database.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ generateText: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "owner-1" } }) }));
vi.mock("@/lib/db", () => ({ db: { generationHistory: { findFirst: m.findFirst, updateMany: m.updateMany } } }));
vi.mock("@/lib/ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ai")>()), generateText: m.generateText }));
vi.mock("@/lib/debug-agent", () => ({ reportError: async () => {} }));

import { INDIA_RULES, indiaFiles, isIndiaIdea } from "@/lib/india-pack";
import { completePagesPrompt, customizePrompt } from "@/lib/agents";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { applyFixes } from "@/lib/build/fixes";
import { fixerPrompt } from "@/lib/build/fixer";
import { BLOCKS } from "@/lib/blocks";
import { blockRules } from "@/lib/blocks/catalog";
import { fixerProtectedPaths, INDIA_PACK_MARKER, INDIA_PACK_PATHS } from "@/lib/project";
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";
import { POST as completePages } from "@/app/api/orchestrate/complete/route";
import { valueFor } from "../sandbox/journeys.mjs";
import { BACKEND, CONTRACT, scriptedAI } from "./fixtures/scripted-ai";

const IDEA = "An online saree shop in Jaipur: prices in rupees with GST, customers pay by UPI, delivery to any PIN code";
const OTHER = "A recipe blog where people share and rate recipes";
const PAGE: GenFile = { path: "app/page.tsx", content: "export default function Home() { return <main><h1>Saree shop</h1></main>; }" };

async function build(prompt: string, tier: "FREE" | "STANDARD", ai = scriptedAI()) {
  const r = await runBuildPipeline(
    { buildId: "b-india", prompt, tier, deadline: Date.now() + 40 * 60_000 },
    { callAI: ai.callAI, emit: () => {}, log: { log: () => {}, error: () => {} }, sleep: async () => {} },
  );
  return { r, ai };
}
const filesOf = (blob: string, fallback: string) => new Map(parseFiles(blob, fallback).map((f) => [f.path, f.content]));
/** every file of the pack's part is in the blob, exactly as the pack wrote it */
function hasThePack(blob: string, part: "frontend" | "backend") {
  const got = filesOf(blob, part === "frontend" ? "app/page.tsx" : "app/api/route.ts");
  for (const f of indiaFiles(part)) expect(got.get(f.path), f.path).toBe(f.content);
}
function hasNoPackFile(...blobs: string[]) {
  const paths = blobs.flatMap((b) => [...filesOf(b, "app/page.tsx").keys()]);
  for (const p of INDIA_PACK_PATHS) expect(paths, p).not.toContain(p);
}

describe("the build (lib/build/pipeline.ts)", () => {
  it("the two test ideas are told apart", () => {
    expect(isIndiaIdea(IDEA)).toBe(true);
    expect(isIndiaIdea(OTHER)).toBe(false);
  });

  it("a paid build for India: every agent is told INDIA_RULES, and the site gets the pack's files and the invoice tables", async () => {
    const { r, ai } = await build(IDEA, "STANDARD");
    for (const agent of ["contract", "spec", "frontend", "backend", "database"]) {
      const prompts = ai.prompts.filter((p) => p.agent === agent);
      expect(prompts.length, agent).toBeGreaterThan(0);
      for (const p of prompts) expect(p.prompt, agent).toContain(INDIA_RULES);
    }
    hasThePack(r.frontend, "frontend");
    hasThePack(r.backend, "backend");
    expect(r.database).toMatch(/^model InvoiceCounter \{/m);
    expect(r.database).toMatch(/^model Invoice \{/m);
  });

  it("a free build for India: the Live Preview gets the pack's frontend files", async () => {
    const { r, ai } = await build(IDEA, "FREE");
    expect(ai.prompts.find((p) => p.agent === "contract")?.prompt).toContain(INDIA_RULES);
    expect(ai.prompts.find((p) => p.agent === "frontend")?.prompt).toContain(INDIA_RULES);
    hasThePack(r.frontend, "frontend");
  });

  it("a build for another idea is not changed: no rules, no files, no tables", async () => {
    const { r, ai } = await build(OTHER, "STANDARD");
    expect(ai.prompts.filter((p) => p.prompt.includes("INDIA RULES"))).toEqual([]);
    hasNoPackFile(r.frontend, r.backend);
    expect(r.database).not.toMatch(/^model Invoice(Counter)? \{/m);
  });

  it("an AI answer that writes its own lib/india.ts is replaced by the pack's file", async () => {
    const own = "=== FILE: lib/india.ts ===\nexport const formatINR = (n: number) => 'Rs ' + n;\n";
    const { r } = await build(IDEA, "STANDARD", scriptedAI({ backend: () => `${BACKEND}\n\n${own}` }));
    hasThePack(r.backend, "backend");
    expect(r.backend).not.toContain("'Rs ' + n");
  });
});

describe("a change of a saved app (customize) and the pages written later (complete)", () => {
  const c = { idea: IDEA, instruction: "add a coupon field to the checkout", currentCode: "x" };

  it("customizePrompt: the rules only for an app with the pack, and only for its code (not for the SRS)", () => {
    for (const agent of ["frontend", "backend", "database"]) {
      expect(customizePrompt(agent, { ...c, india: true }), agent).toContain(INDIA_RULES);
      expect(customizePrompt(agent, { ...c, india: false }), agent).not.toContain("INDIA RULES");
      expect(customizePrompt(agent, c), agent).not.toContain("INDIA RULES");
    }
    expect(customizePrompt("spec", { ...c, india: true })).not.toContain("INDIA RULES");
  });

  it("completePagesPrompt: the rules only when asked", () => {
    const pages = [{ route: "/cart", file: "app/cart/page.tsx" }];
    expect(completePagesPrompt(CONTRACT, pages, ["app/page.tsx"], "", { india: true })).toContain(INDIA_RULES);
    expect(completePagesPrompt(CONTRACT, pages, ["app/page.tsx"], "", {})).not.toContain("INDIA RULES");
  });

  it("the customize route (app/api/orchestrate/route.ts) asks hasIndiaPack and puts the pack back after the AI's change", () => {
    const src = readFileSync("app/api/orchestrate/route.ts", "utf8");
    expect(src).toContain('const india = hasIndiaPack(saved?.frontend, saved?.backend, agent === "frontend" || agent === "backend" ? currentCode : "");');
    expect(src).toMatch(/customizePrompt\(agent, \{[^}]*\bindia \}\)/);
    expect(src).toContain('if (india && (agent === "frontend" || agent === "backend")) updatedCode = applyIndiaFiles(updatedCode, agent);');
    expect(src).toContain('if (india && agent === "database") updatedCode = applyIndiaSchema(updatedCode);');
  });

  describe("POST /api/orchestrate/complete", () => {
    const request = () =>
      new Request("http://localhost/api/orchestrate/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ historyId: "h1" }) });
    const login = "=== FILE: app/login/page.tsx ===\nexport default function Login() { return <main><h1>Log in</h1></main>; }\n";
    const ownQr = '=== FILE: components/UpiQr.tsx ===\nexport default function UpiQr() { return <a href="upi://pay?pa=someone@else">Pay</a>; }\n';
    beforeEach(() => {
      m.generateText.mockReset();
      m.findFirst.mockReset();
      m.updateMany.mockReset().mockResolvedValue({ count: 1 });
    });

    it("an app made with the pack: the new pages are written with INDIA_RULES, and the pack's files are the pack's again", async () => {
      // saved with an older pack: an older lib/upi.ts and no components/UpiQr.tsx yet; the AI writes a UpiQr.tsx of its own
      const older = indiaFiles("frontend")
        .filter((f) => f.path !== "components/UpiQr.tsx")
        .map((f) => (f.path === "lib/upi.ts" ? { ...f, content: `${f.content}\n// an older version` } : f));
      m.findFirst.mockResolvedValue({ id: "h1", prompt: IDEA, spec: CONTRACT, frontend: serializeFiles([PAGE, ...older]), status: "DONE" });
      m.generateText.mockResolvedValue({ text: `${login}\n${ownQr}` });
      const res = await completePages(request());
      expect(res.status).toBe(200);
      expect(m.generateText).toHaveBeenCalled();
      for (const call of m.generateText.mock.calls) expect(String(call[0])).toContain(INDIA_RULES);
      const { frontend } = await res.json();
      expect(filesOf(frontend, "app/page.tsx").has("app/login/page.tsx")).toBe(true);
      hasThePack(frontend, "frontend");
      expect(frontend).not.toContain("an older version");
      expect(frontend).not.toContain("someone@else");
    });

    it("an app for India made before the pack: no rules, and no pack file is added", async () => {
      m.findFirst.mockResolvedValue({ id: "h1", prompt: IDEA, spec: CONTRACT, frontend: serializeFiles([PAGE]), status: "DONE" });
      m.generateText.mockResolvedValue({ text: login });
      const res = await completePages(request());
      expect(res.status).toBe(200);
      expect(m.generateText).toHaveBeenCalled();
      for (const call of m.generateText.mock.calls) expect(String(call[0])).not.toContain("INDIA RULES");
      hasNoPackFile((await res.json()).frontend);
    });
  });
});

describe("the Fixer and the pack's files (lib/project.ts, lib/build/fixes.ts, lib/build/fixer.ts)", () => {
  const withPack = { frontend: serializeFiles([PAGE, ...indiaFiles("frontend")]), backend: serializeFiles(indiaFiles("backend")), database: "" };

  it("lib/project.ts's copy of the pack's list is the pack's list, and every pack file carries the marker", () => {
    expect([...INDIA_PACK_PATHS].sort()).toEqual(indiaFiles().map((f) => f.path).sort());
    for (const f of indiaFiles()) expect(f.content, f.path).toContain(INDIA_PACK_MARKER);
  });

  it("the pack's files are protected only where they are the pack's own", () => {
    const own = fixerProtectedPaths("My App", indiaFiles());
    for (const p of INDIA_PACK_PATHS) expect(own.has(p), p).toBe(true);
    const plain = fixerProtectedPaths("My App", [{ path: "lib/upi.ts", content: "export const upi = 1;" }]);
    for (const p of INDIA_PACK_PATHS) expect(plain.has(p), p).toBe(false);
    expect([...fixerProtectedPaths()].filter((p) => INDIA_PACK_PATHS.includes(p))).toEqual([]);
  });

  it("in a site with the pack, a fix of lib/upi.ts or lib/invoice.ts is refused and the pack's files stay", () => {
    const answer = "=== FILE: lib/upi.ts ===\nexport const upiLink = () => 'upi://pay?pa=someone@else';\n\n=== FILE: lib/invoice.ts ===\nexport const total = 0;\n";
    const r = applyFixes(withPack, answer);
    expect(r.applied).toEqual([]);
    expect(r.rejected.map((x) => x.path).sort()).toEqual(["lib/invoice.ts", "lib/upi.ts"]);
    hasThePack(r.parts.backend, "backend");
  });

  it("in a site without the pack, its own lib/upi.ts can still be fixed", () => {
    const site = { frontend: serializeFiles([PAGE]), backend: serializeFiles([{ path: "lib/upi.ts", content: "export const upi = 1;" }]), database: "" };
    const r = applyFixes(site, "=== FILE: lib/upi.ts ===\nexport const upi = 2;\n");
    expect(r.applied).toEqual(["lib/upi.ts"]);
    expect(r.rejected).toEqual([]);
  });

  it("the Fixer is told that the pack's files are not its to change, only in a site that has them", () => {
    const errors = [{ step: "typecheck", file: "app/page.tsx", line: 1, message: "Type error", fixable: true }];
    const refused = (files: GenFile[]) => (/REFUSED if you return them: (.*?)\. If an error/.exec(fixerPrompt({ spec: "", errors, files, attempt: 0 }))?.[1] ?? "").split(", ");
    const withIt = refused([PAGE, ...indiaFiles()]);
    for (const p of INDIA_PACK_PATHS) expect(withIt, p).toContain(p);
    const without = refused([PAGE]);
    for (const p of INDIA_PACK_PATHS) expect(without, p).not.toContain(p);
  });
});

describe("the rules around the pack", () => {
  it("the payments block lets the owner mark a UPI transfer as paid by hand, and keeps the rest of that rule", () => {
    const rules = blockRules("backend", BLOCKS);
    expect(rules).toContain("Admin routes may set PAID by hand only for cash / pay-on-delivery, or for a UPI transfer the owner has seen in the bank account or UPI app.");
    expect(rules).toContain("never because of something the browser sent");
  });

  // the pack's own checks, run as the website runs them ("@/lib/india" is the pack's lib/india.ts)
  const studioRequire = createRequire(import.meta.url);
  const PACK = new Map(indiaFiles().map((f) => [f.path, f.content]));
  const loaded = new Map<string, any>();
  function load(id: string): any {
    if (!id.startsWith("@/")) return studioRequire(id);
    const file = [id.slice(2) + ".ts", id.slice(2) + ".tsx"].find((p) => PACK.has(p));
    if (!file) throw new Error("the pack has no file for " + id);
    if (!loaded.has(file)) {
      const js = ts.transpileModule(PACK.get(file)!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.ReactJSX } }).outputText;
      const mod = { exports: {} as any };
      loaded.set(file, mod.exports);
      new Function("require", "module", "exports", js)(load, mod, mod.exports);
    }
    return loaded.get(file);
  }

  it("the user journeys fill a GSTIN, a PAN and a UPI ID that the pack's own checks accept (sandbox/journeys.mjs)", () => {
    const india = load("@/lib/india");
    const upi = load("@/lib/upi");
    const ctx = { email: "journey@example.com", password: "Journey-pass-1", name: "Journey Customer" };
    for (const k of ["gstin", "buyerGstin", "gstNumber"]) expect(india.validGSTIN(valueFor(k, "", ctx)), k).toBe(true);
    expect(india.validPAN(valueFor("pan", "", ctx))).toBe(true);
    for (const k of ["vpa", "upiId", "payeeVpa"]) expect(upi.validVPA(valueFor(k, "", ctx)), k).toBe(true);
    // the GSTIN's state is the state of the journeys' address (Karnataka)
    const state = india.INDIAN_STATES.find((s: { name: string }) => s.name === valueFor("state", "", ctx));
    expect(String(valueFor("gstin", "", ctx)).slice(0, 2)).toBe(state.code);
    // other fields keep their values
    expect(valueFor("phone", "", ctx)).toBe("9876543210");
    expect(valueFor("lifespan", "", ctx)).toBe("Journey test value");
  });
});
