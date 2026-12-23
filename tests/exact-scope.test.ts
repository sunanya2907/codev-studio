// "Only these pages" means only these pages. A template (shop, school, clinic ...) adds what such a site usually has; when the
// person asks for exactly what they listed, or answers Agent 1's scope question with "Only what I listed", those extras stay out
// (more code nobody asked for is more that can fail). The template's legal rules stay.
import { describe, expect, it, vi } from "vitest";
import { EXACT_SCOPE_RULE, exactScope, exactScoped, industryContractIssues, industryPages, industryRules, pickIndustry, usualPages, withIndustryBlocks } from "@/lib/industries";
import { blocksFor } from "@/lib/blocks/catalog";
import { contractPrompt, srsPrompt } from "@/lib/agents";
import { ONLY_WHAT_I_LISTED, planningBuildPrompt, scopeQuestion } from "@/lib/planning";

const COPY_CHECKING = "A full-stack copy checking website where teachers check students' answer copies. An admin dashboard adds classes and teachers.";
const BAKERY_EXACT = 'A website for "Sunrise Bakery" with menu, cart and checkout (pay on delivery). Keep it to exactly these pages.';

describe("exact scope", () => {
  it("recognises the ways people say it, and not ordinary sentences", () => {
    for (const s of ["Keep it to exactly these pages.", "Only these pages please", "Answer: Only what I listed", "no extra pages", "just these screens", "exactly what I asked for"]) expect(exactScope(s), s).toBe(true);
    for (const s of ["only this teacher can edit marks", "only admins see results", "exactly 3 products on the home page", "an online shop"]) expect(exactScope(s), s).toBe(false);
  });

  it("the template keeps its legal rules but adds no pages, data or blocks of its own", () => {
    const school = pickIndustry(`${COPY_CHECKING} Only these pages.`)!;
    expect(school.id).toBe("school");
    expect(school.required).toEqual({ entities: [], endpoints: [], pages: [] });
    expect(school.blocks).toEqual([]);
    const rules = industryRules("contract", school);
    expect(rules).toContain("CHILDREN'S DATA"); // the law still applies to students' copies
    expect(rules).not.toContain("INDUSTRY TEMPLATE");
    expect(rules).not.toContain("MUST contain");
    expect(industryRules("frontend", school) + industryRules("backend", school) + industryRules("database", school)).toBe("");
    expect(industryContractIssues("## 5. Data Model\nnothing", school)).toEqual([]);
    expect(industryPages(school)).toEqual([]);
    // the clinic keeps the telemedicine rules
    expect(industryRules("contract", exactScoped(pickIndustry("a clinic with doctor appointments")!))).toContain("Telemedicine");
    // without the words, the full template as before
    const full = pickIndustry(COPY_CHECKING)!;
    expect(full.required.pages.length).toBeGreaterThan(0);
    expect(industryRules("contract", full)).toContain("MUST contain");
  });

  it("the bakery: 'Keep it to exactly these pages' gets no template blocks; Agent 1 is told", () => {
    const ind = pickIndustry(BAKERY_EXACT);
    const ids = withIndustryBlocks(blocksFor({ idea: BAKERY_EXACT, shop: true }), ind, BAKERY_EXACT).map((b) => b.id);
    expect(ids).not.toContain("payments");
    // only the blocks the idea's own words ask for (opening hours and address: business-info), none from the template
    expect(ids).toEqual(blocksFor({ idea: BAKERY_EXACT, shop: true }).map((b) => b.id));
    const school = pickIndustry(`${COPY_CHECKING} Only these pages.`);
    expect(withIndustryBlocks([], school, COPY_CHECKING)).toEqual([]); // the school template's notifications, uploads and maps stay out
    expect(contractPrompt(BAKERY_EXACT)).toContain(EXACT_SCOPE_RULE);
    expect(srsPrompt(BAKERY_EXACT)).toContain(EXACT_SCOPE_RULE);
    expect(contractPrompt("A bakery website with cart and checkout")).not.toContain("EXACT SCOPE");
  });
});

describe("Agent 1's scope question (planning chat, round 1)", () => {
  it("asked when a template would add pages; not when the idea already says 'only these'; not without a template", () => {
    const q = scopeQuestion(COPY_CHECKING)!;
    expect(q.id).toBe("r1scope");
    expect(q.question).toContain("school");
    expect(q.question).toContain("/courses");
    expect(q.options).toEqual([ONLY_WHAT_I_LISTED, "Add the usual pages too"]);
    expect(scopeQuestion(`${COPY_CHECKING} Only these pages.`)).toBeNull();
    expect(scopeQuestion("A personal note-taking tool")).toBeNull();
    expect(usualPages(pickIndustry(COPY_CHECKING)!)).not.toContain("[");
  });

  it("answering 'Only what I listed' makes the build exact", () => {
    const prompt = planningBuildPrompt(COPY_CHECKING, [{ question: scopeQuestion(COPY_CHECKING)!.question, answer: ONLY_WHAT_I_LISTED }]);
    expect(exactScope(prompt)).toBe(true);
    expect(pickIndustry(prompt)!.required.pages).toEqual([]);
    expect(exactScope(planningBuildPrompt(COPY_CHECKING, [{ question: "Extras?", answer: "Add the usual pages too" }]))).toBe(false);
  });

  it("/api/clarify puts the scope question first in round 1, even when Agent 1 had nothing else to ask", async () => {
    vi.resetModules();
    vi.doMock("@/auth", () => ({ auth: async () => ({ user: { id: "u1" } }) }));
    vi.doMock("@/lib/consent-guard", () => ({ consentMissing: async () => null }));
    vi.doMock("@/lib/rate-limit", () => ({ LIMITS: { freeAiPerUser: { max: 40, windowMs: 1 } }, rateLimit: async () => ({ ok: true }), tooManyRequests: () => new Response(null, { status: 429 }) }));
    vi.doMock("@/lib/activity", () => ({ logActivity: async () => {} }));
    vi.doMock("@/lib/debug-agent", () => ({ reportError: async () => {} }));
    const generateText = vi.fn(async () => ({ text: '{"done":true,"summary":"x"}' }));
    vi.doMock("@/lib/ai", async () => ({ ...(await vi.importActual<object>("@/lib/ai/types")), aiConfigured: () => true, generateText }));
    const { POST } = await import("@/app/api/clarify/route");
    const ask = (round: number) => POST(new Request("http://x", { method: "POST", body: JSON.stringify({ prompt: COPY_CHECKING, round, answers: [] }), headers: { "content-type": "application/json" } }));
    const r0 = await (await ask(0)).json();
    expect(r0.done).toBe(false);
    expect(r0.questions.map((q: { id: string }) => q.id)).toEqual(["r1scope"]);
    const r1 = await (await ask(1)).json();
    expect(r1).toEqual({ done: true, questions: [], summary: "x" });
  });
});
