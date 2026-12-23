// Paid builds that pass: cut-off AI answers are never kept (lib/build/truncation.ts), the Fixer works at the root and in small
// requests (lib/build/fixer.ts planFixes / requestFix), and the contract builds what was asked (lib/agents.ts SCOPE_RULE).
// Found while testing: 3 of 3 paid builds failed after frontend parts and a Fixer answer were cut off at the output limit.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeCallAI, type CallAI } from "@/lib/build/ai-call";
import { continuationPrompt, dropCutFile, filePathsOf, withoutFiles, writeFilesInParts } from "@/lib/build/truncation";
import { CONTINUATIONS, runBuildPipeline } from "@/lib/build/pipeline";
import { FIXER_FILES_PER_REQUEST, FIXER_MAX_REQUESTS, fixerPrompt, planFixes, requestFix } from "@/lib/build/fixer";
import { contractPrompt, SCOPE_RULE } from "@/lib/agents";
import { scriptedAI } from "./fixtures/scripted-ai";
import type { BuildError } from "@/lib/build/verify-types";
import type { GenFile } from "@/lib/files";

const root = path.resolve(__dirname, "..");
const quiet = { log: () => {}, error: () => {} };
const file = (p: string, body = `export default function X() { return <main>${p}</main>; }`) => `=== FILE: ${p} ===\n${body}\n`;

/** A fake AI that answers from a list and says which answers were cut off (like makeCallAI does). */
function fakeAI(answers: { text: string; truncated?: boolean }[]) {
  const prompts: string[] = [];
  const callAI: CallAI = async (prompt, extra) => {
    prompts.push(prompt);
    const a = answers[prompts.length - 1] ?? { text: "" };
    extra?.onResult?.({ truncated: !!a.truncated, chars: a.text.length, provider: "fake" });
    return a.text;
  };
  return { callAI, prompts };
}

describe("cut-off answers", () => {
  it("drops only the unfinished last file and names it", () => {
    const text = file("app/page.tsx") + file("app/about/page.tsx") + "=== FILE: app/menu/page.tsx ===\nexport default function Menu() { return <main><ul><li";
    const cut = dropCutFile(text);
    expect(cut.dropped).toBe("app/menu/page.tsx");
    expect(filePathsOf(cut.text)).toEqual(["app/page.tsx", "app/about/page.tsx"]);
    expect(cut.text).not.toContain("<li");
    expect(dropCutFile("no files at all")).toEqual({ text: "", dropped: null });
    expect(filePathsOf(withoutFiles(text, ["app/about/page.tsx"]))).toEqual(["app/page.tsx", "app/menu/page.tsx"]);
  });

  it("makeCallAI tells the caller when the provider cut the answer off, without passing the callback to the provider", async () => {
    const seen: Record<string, unknown>[] = [];
    const { callAI } = makeCallAI({
      generate: async (_p, opts) => (seen.push(opts as Record<string, unknown>), { text: "half", provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: true }),
      deadline: Date.now() + 60_000,
      userId: "u1",
      purpose: "build",
    });
    let info: unknown;
    await callAI("p", { agent: "frontend", onResult: (i) => (info = i) });
    expect(info).toEqual({ truncated: true, chars: 4, provider: "gemini" });
    expect(seen[0]).not.toHaveProperty("onResult");
    expect(seen[0]).toMatchObject({ agent: "frontend" });
  });

  it("writes a long answer in parts: keeps the complete files, asks again for the cut one and the rest, never keeps a cut file", async () => {
    const ai = fakeAI([
      { text: file("app/page.tsx") + file("lib/api.ts", "export const api = 1;") + "=== FILE: app/menu/page.tsx ===\nexport default function Menu() { return <ul", truncated: true },
      // the follow-up rewrites a file that is already complete (ignored) and adds the rest
      { text: file("app/page.tsx", "// a second version that must not win") + file("app/menu/page.tsx") + file("app/orders/page.tsx") },
    ]);
    const cuts: unknown[] = [];
    const r = await writeFilesInParts(ai.callAI, "BASE", { agent: "frontend" }, { maxContinuations: 3, onCut: (c) => cuts.push(c) });
    expect(filePathsOf(r.text)).toEqual(["app/page.tsx", "lib/api.ts", "app/menu/page.tsx", "app/orders/page.tsx"]);
    expect(r.text).not.toContain("a second version");
    expect(r.text).not.toMatch(/return <ul\s*$/m);
    expect(r).toMatchObject({ continuations: 1, incomplete: false, dropped: ["app/menu/page.tsx"] });
    expect(cuts).toEqual([{ round: 0, kept: 2, dropped: "app/menu/page.tsx" }]);
    // the follow-up lists what is done and asks for the cut file first
    expect(ai.prompts[1]).toBe(continuationPrompt("BASE", ["app/page.tsx", "lib/api.ts"], "app/menu/page.tsx"));
    expect(ai.prompts[1]).toContain("ALREADY WRITTEN");
    expect(ai.prompts[1]).toMatch(/app\/menu\/page\.tsx was cut off/);
  });

  it("stops after the allowed follow-ups (or when time runs out) and still returns only complete files", async () => {
    const cutAnswer = (n: number) => ({ text: file(`app/p${n}/page.tsx`) + `=== FILE: app/q${n}/page.tsx ===\nexport default function Q() { return <div`, truncated: true });
    const ai = fakeAI([cutAnswer(1), cutAnswer(2), cutAnswer(3)]);
    const r = await writeFilesInParts(ai.callAI, "BASE", {}, { maxContinuations: 2 });
    expect(ai.prompts).toHaveLength(3);
    expect(r.incomplete).toBe(true);
    expect(filePathsOf(r.text)).toEqual(["app/p1/page.tsx", "app/p2/page.tsx", "app/p3/page.tsx"]);
    expect(r.text).not.toMatch(/<div\s*$/m);
    const timeUp = fakeAI([cutAnswer(1), cutAnswer(2)]);
    const r2 = await writeFilesInParts(timeUp.callAI, "BASE", {}, { maxContinuations: 3, canContinue: () => false });
    expect(timeUp.prompts).toHaveLength(1);
    expect(r2.incomplete).toBe(true);
  });

  it("a paid build continues a cut-off frontend part instead of keeping its half-written last page", async () => {
    const base = scriptedAI();
    let part1 = 0;
    const logs: string[] = [];
    // part 1 is cut off in the middle of app/register/page.tsx on its first answer; the follow-up writes it completely
    const callAI: CallAI = async (prompt, extra) => {
      const isPart1 = extra?.agent === "frontend" && /engineer 1 of 3/.test(prompt);
      if (isPart1 && ++part1 === 1) {
        extra?.onResult?.({ truncated: true, chars: 100, provider: "fake" });
        return file("app/page.tsx") + file("app/login/page.tsx") + "=== FILE: app/register/page.tsx ===\nexport default function Register() { return <form";
      }
      if (isPart1) {
        expect(prompt).toContain("ALREADY WRITTEN");
        extra?.onResult?.({ truncated: false, chars: 100, provider: "fake" });
        return file("app/register/page.tsx", "export default function Register() { return <form>complete</form>; }");
      }
      return base.callAI(prompt, extra);
    };
    const r = await runBuildPipeline(
      { buildId: "b1", prompt: "a corner shop with products, cart and admin", tier: "STANDARD", deadline: Date.now() + 40 * 60_000 },
      { callAI, emit: () => {}, log: { log: (...a: unknown[]) => logs.push(a.join(" ")), error: () => {} }, sleep: async () => {} },
    );
    expect(part1).toBe(2);
    expect(r.frontend).toContain("<form>complete</form>");
    expect(r.frontend).not.toMatch(/return <form\s*\n/);
    expect(logs.some((l) => l.startsWith("FRONTEND PART CUT") && l.includes('"dropped":"app/register/page.tsx"'))).toBe(true);
    expect(CONTINUATIONS.frontendPart).toBeGreaterThanOrEqual(2);
  });

  it("the quality repair and the page completion never apply a cut-off file either", () => {
    const pipeline = fs.readFileSync(path.join(root, "lib/build/pipeline.ts"), "utf8");
    expect(pipeline).toMatch(/reply\.truncated \? dropCutFile\(reply\.text\)\.text : reply\.text/);
    const complete = fs.readFileSync(path.join(root, "app/api/orchestrate/complete/route.ts"), "utf8");
    expect(complete).toMatch(/if \(!r\.truncated\) return \{ b, text \};[\s\S]*dropCutFile\(text\)/);
  });
});

const err = (over: Partial<BuildError>): BuildError => ({ step: "typecheck", message: "Type error", fixable: true, ...over });
const files = (paths: string[]): GenFile[] => paths.map((p) => ({ path: p, content: `// ${p}\nexport default function X() { return null; }` }));

describe("the smarter Fixer", () => {
  const project = files(["app/page.tsx", "app/menu/page.tsx", "app/orders/page.tsx", "app/admin/page.tsx", "app/admin/orders/page.tsx", "app/cart/page.tsx", "app/about/page.tsx", "lib/api.ts", "prisma/schema.prisma"]);
  // 5 pages fail because ONE shared component is missing; 4 other pages have their own errors
  const errors = [
    ...["app/page.tsx", "app/menu/page.tsx", "app/orders/page.tsx", "app/admin/page.tsx", "app/admin/orders/page.tsx"].map((f) => err({ file: f, message: "Cannot find module '@/components/MenuCard' or its corresponding type declarations." })),
    err({ file: "app/cart/page.tsx", message: "Property 'qty' does not exist on type 'Item'." }),
    err({ file: "app/about/page.tsx", message: "'x' is possibly undefined." }),
    err({ file: "app/orders/page.tsx", message: "Type 'string' is not assignable to type 'number'." }),
    err({ file: "app/menu/page.tsx", message: "Cannot find name 'useState'." }),
  ];

  it("fixes the shared root first, then the rest by file, at most 3 files per request and 4 requests per round", () => {
    const plan = planFixes(project, errors);
    expect(plan[0]).toMatchObject({ focus: ["components/MenuCard.tsx"], root: true });
    expect(plan[0].errors).toHaveLength(5);
    for (const g of plan) expect(g.focus.length).toBeLessThanOrEqual(FIXER_FILES_PER_REQUEST);
    expect(plan.slice(1).flatMap((g) => g.errors)).toHaveLength(4);
    expect(plan.length).toBeLessThanOrEqual(FIXER_MAX_REQUESTS);
    // a broken shared file used in several places is a root too; one error in one page is not
    const broken = planFixes(project, [err({ file: "app/menu/page.tsx", message: `Module '"@/lib/api"' has no exported member 'getMenu'.` }), err({ file: "app/orders/page.tsx", message: `Module '"@/lib/api"' has no exported member 'getOrders'.` })]);
    expect(broken).toEqual([{ focus: ["lib/api.ts"], errors: expect.any(Array), root: true }]);
    expect(planFixes(project, [err({ file: "app/cart/page.tsx" })])).toEqual([{ focus: ["app/cart/page.tsx"], errors: expect.any(Array), root: false }]);
    // many files: the rest waits for the next round
    const many = files(Array.from({ length: 20 }, (_, i) => `app/p${i}/page.tsx`));
    const plan2 = planFixes(many, many.map((f) => err({ file: f.path })));
    expect(plan2).toHaveLength(FIXER_MAX_REQUESTS);
    expect(plan2.flatMap((g) => g.errors)).toHaveLength(FIXER_MAX_REQUESTS * FIXER_FILES_PER_REQUEST);
  });

  it("tells each request its focus and to fix the root once instead of patching every page", () => {
    const p = fixerPrompt({ spec: "x", errors: errors.slice(0, 5), files: project, attempt: 1, focus: ["components/MenuCard.tsx"] });
    expect(p).toContain("FOCUS OF THIS REQUEST: fix these errors by changing ONLY these files (create a file that does not exist yet): components/MenuCard.tsx");
    expect(p).toMatch(/fix it at the root/);
    expect(fixerPrompt({ spec: "x", errors: errors.slice(0, 1), files: project, attempt: 0 })).not.toContain("FOCUS OF THIS REQUEST");
  });

  it("runs the root request first, then the others; a later request does not overwrite a file an earlier one fixed; a cut-off answer keeps only complete files", async () => {
    const parts = { frontend: project.filter((f) => f.path.startsWith("app/")).map((f) => file(f.path, f.content)).join(""), backend: file("lib/api.ts", "export const api = 1;"), database: "datasource db {}\nmodel User { id String @id }" };
    const order: string[] = [];
    const callAI: CallAI = async (prompt, extra) => {
      const focus = /FOCUS OF THIS REQUEST: [^:]+: (.+?)\. Other errors/.exec(prompt)?.[1] ?? "";
      order.push(focus);
      if (focus === "components/MenuCard.tsx") {
        // the root request: sees nothing created yet, creates the component
        extra?.onResult?.({ truncated: false, chars: 1, provider: "fake" });
        return file("components/MenuCard.tsx", "export default function MenuCard() { return null; }");
      }
      if (focus.includes("app/orders/page.tsx")) {
        // later requests see the component the root request created
        expect(prompt).toContain("components/MenuCard.tsx");
        extra?.onResult?.({ truncated: true, chars: 1, provider: "fake" });
        return file("app/orders/page.tsx", "export default function Orders() { return <main>fixed</main>; }") + file("components/MenuCard.tsx", "// an overwrite that must be skipped") + "=== FILE: app/menu/page.tsx ===\nexport default function M() { return <div";
      }
      extra?.onResult?.({ truncated: false, chars: 1, provider: "fake" });
      return file("app/cart/page.tsx", "export default function Cart() { return <main>cart</main>; }");
    };
    const logs: string[] = [];
    const r = await requestFix(callAI, parts, { spec: "x", errors, files: project, attempt: 1 }, "App", { log: (...a: unknown[]) => logs.push(a.join(" ")) });
    expect(order[0]).toBe("components/MenuCard.tsx");
    expect(order.length).toBeGreaterThan(1);
    expect(r.applied).toContain("components/MenuCard.tsx");
    expect(r.applied).toContain("app/orders/page.tsx");
    expect(r.parts.frontend + r.parts.backend).toContain("export default function MenuCard() { return null; }");
    expect(r.parts.frontend + r.parts.backend).not.toContain("an overwrite that must be skipped");
    expect(r.parts.frontend).not.toMatch(/return <div\s*$/m); // the cut-off app/menu/page.tsx was not applied
    expect(r.rejected.some((x) => /another repair/.test(x.reason))).toBe(false); // a skipped duplicate is not a refusal for the AI
    expect(logs.some((l) => l.startsWith("FIXER PLAN"))).toBe(true);
    expect(logs.some((l) => l.startsWith("FIXER ANSWER CUT"))).toBe(true);
  });

  it("one small group still goes as one plain request", async () => {
    const ai = fakeAI([{ text: file("app/cart/page.tsx", "export default function Cart() { return <main>ok</main>; }") }]);
    const parts = { frontend: file("app/cart/page.tsx"), backend: "", database: "" };
    const r = await requestFix(ai.callAI, parts, { spec: "x", errors: [err({ file: "app/cart/page.tsx" })], files: files(["app/cart/page.tsx"]), attempt: 0 }, "App", quiet);
    expect(ai.prompts).toHaveLength(1);
    expect(r.applied).toEqual(["app/cart/page.tsx"]);
  });
});

describe("build what was asked", () => {
  it("the contract agent is told to leave out extras the idea and its industry template do not ask for", () => {
    const p = contractPrompt("a bakery website with a menu and online orders");
    expect(p).toContain(SCOPE_RULE);
    expect(SCOPE_RULE).toMatch(/wishlists, coupons or discount codes, a blog, a newsletter/);
    expect(SCOPE_RULE).toMatch(/INDUSTRY TEMPLATE below requires/);
  });

  it("the worker log says why the site has its size (industry and where each block came from)", async () => {
    const logs: string[] = [];
    await runBuildPipeline(
      { buildId: "b1", prompt: "a corner shop with products, cart and admin", tier: "STANDARD", deadline: Date.now() + 40 * 60_000 },
      { callAI: scriptedAI().callAI, emit: () => {}, log: { log: (...a: unknown[]) => logs.push(a.join(" ")), error: () => {} }, sleep: async () => {} },
    );
    const scope = logs.find((l) => l.startsWith("BUILD SCOPE"));
    expect(scope).toBeDefined();
    expect(JSON.parse(scope!.slice("BUILD SCOPE ".length))).toMatchObject({ buildId: "b1", industry: "shop", blocks: expect.arrayContaining([expect.objectContaining({ id: "payments" })]) });
  });
});
