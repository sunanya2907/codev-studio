// Industry templates (lib/industries): which template an idea gets, what each agent is told, the contract check that drives the contract
// agent's second try, the pages the completion pass must write, and the whole pipeline with a clinic idea.
import { describe, expect, it } from "vitest";
import { INDUSTRIES, industryById, industryContractIssues, industryPages, industryRules, pickIndustry, withIndustryBlocks, type IndustryId } from "@/lib/industries";
import { BLOCKS, blockById, blockIds } from "@/lib/blocks";
import { backendPrompt, contractPrompt, customizePrompt, frontendPrompt } from "@/lib/agents";
import { expectedRoutes, missingPages } from "@/lib/quality";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { scriptedAI } from "./fixtures/scripted-ai";

const id = (idea: string) => pickIndustry(idea)?.id ?? null;

/** A contract that names the first allowed entity, endpoint and page of every requirement (the shape agent 1 is asked for). */
function contractFor(ind: IdeaIndustry, swap: Record<string, string> = {}, drop: string[] = []) {
  const name = (s: string) => swap[s] ?? s;
  const keep = (s: string) => !drop.includes(s);
  const i = industryById(ind);
  return [
    "# Contract: Test",
    "## 5. Data Model",
    ...i.required.entities.map((a) => a[0]).filter(keep).map((e) => `### ${name(e)}\n| field | type | constraints |\n| id | String | @id |`),
    "### User\n| email | String | unique |",
    "## 6. API Contract",
    "| method | path | auth |",
    ...i.required.endpoints.map((a) => a[0]).filter(keep).map((p) => `| GET | ${name(p)} | public |`),
    "## 7. Pages & UI Flows",
    "| route | purpose |",
    ...i.required.pages.map((a) => a[0]).filter(keep).map((p) => `| ${name(p)} | page |`),
  ].join("\n");
}
type IdeaIndustry = IndustryId;

describe("which template an idea gets", () => {
  it("in plain words, with a sensible order and no template for ideas that fit none", () => {
    const cases: [string, IndustryId | null][] = [
      ["A dental clinic where patients book appointments online", "clinic"],
      ["Coaching institute for NEET students with admissions", "school"],
      ["Salon booking with stylists and time slots", "booking"],
      ["Yoga classes booking for my studio", "booking"],
      ["Turf court booking in Pune", "booking"],
      ["An online store for handloom sarees", "shop"],
      ["Portfolio for a wedding photographer", "portfolio"],
      ["Inventory management system for warehouses", "saas"],
      ["A CRM for real estate agents with workspaces", "saas"],
      ["A personal travel blog", null],
      ["A fitness tracker with a nice dashboard", null], // "dashboard" alone does not make a team SaaS
    ];
    for (const [idea, want] of cases) expect(id(idea), idea).toBe(want);
  });
  it("every template has rules for every agent, and the contract rules list what the code will check", () => {
    for (const i of INDUSTRIES) {
      for (const agent of ["contract", "frontend", "backend", "database"] as const) expect(industryRules(agent, i).trim().length, `${i.id} ${agent}`).toBeGreaterThan(80);
      const c = industryRules("contract", i);
      expect(c).toContain("MUST contain (checked by code)");
      for (const alts of i.required.pages) expect(c).toContain(alts[0]);
    }
    expect(industryRules("backend", null)).toBe("");
  });
  it("templates switch on the integration blocks they need, without duplicates and in the catalogue's order", () => {
    expect(blockIds(withIndustryBlocks([], industryById("clinic")))).toEqual(["notifications", "maps", "business-info"]);
    expect(blockIds(withIndustryBlocks([blockById("google-login"), blockById("notifications")], industryById("booking")))).toEqual(["payments", "notifications", "maps", "google-login"]);
    expect(withIndustryBlocks(BLOCKS, null)).toEqual([...BLOCKS]);
  });
});

describe("the contract check", () => {
  it("a complete contract passes for every template", () => {
    for (const i of INDUSTRIES) expect(industryContractIssues(contractFor(i.id), i), i.id).toEqual([]);
    expect(industryContractIssues("anything", null)).toEqual([]);
  });
  it("other allowed names and route styles count: Organization for Workspace, /projects/:slug, /doctors/{doctorId}", () => {
    expect(industryContractIssues(contractFor("saas", { Workspace: "Organization", "/api/workspaces": "/api/organizations" }), industryById("saas"))).toEqual([]);
    expect(industryContractIssues(contractFor("portfolio", { "/work": "/projects", "/work/[slug]": "/projects/:slug" }), industryById("portfolio"))).toEqual([]);
    expect(industryContractIssues(contractFor("clinic", { "/doctors/[id]": "/doctors/{doctorId}" }), industryById("clinic"))).toEqual([]);
  });
  it("what is missing is named per section, so the second try can add exactly that", () => {
    const issues = industryContractIssues(contractFor("booking", {}, ["Booking", "/api/availability", "/book"]), industryById("booking"));
    expect(issues).toEqual([
      "Section 5 (Bookings (salon, spa, gym, consultants, rentals, tables)) is missing the entities: Booking or Appointment or Reservation.",
      "Section 6 (Bookings (salon, spa, gym, consultants, rentals, tables)) is missing the endpoints: /api/availability or /api/slots.",
      "Section 7 (Bookings (salon, spa, gym, consultants, rentals, tables)) is missing the pages: /book or /booking.",
    ]);
  });
  it("a name in the wrong section or a longer route does not count", () => {
    const clinic = industryById("clinic");
    const wrongPlace = contractFor("clinic", {}, ["Appointment"]).replace("## 6. API Contract", "## 6. API Contract\nAppointment objects are returned.");
    expect(industryContractIssues(wrongPlace, clinic)[0]).toMatch(/missing the entities: Appointment/);
    const longer = contractFor("clinic", { "/doctors": "/doctorsx" });
    expect(industryContractIssues(longer, clinic).join(" ")).toMatch(/missing the pages: \/doctors\b/);
  });
  it("the completion pass expects the template's pages, under the name the contract chose", () => {
    const c = contractFor("portfolio", { "/work": "/projects", "/work/[slug]": "/projects/[slug]" });
    expect(industryPages(industryById("portfolio"), c)).toEqual(["/projects", "/projects/[slug]", "/admin/projects", "/admin/messages"]);
    expect(expectedRoutes("", false, ["/doctors"])).toContain("/doctors");
    const missing = missingPages("", "=== FILE: app/page.tsx ===\nexport default function H() { return null; }\n", false, ["/doctors"]).map((m) => m.file);
    expect(missing).toContain("app/doctors/page.tsx");
  });
});

describe("what the agents are told", () => {
  it("every agent of a build gets its template's rules; customizations keep them for code modules", () => {
    const school = industryById("school");
    expect(contractPrompt("idea", false, false, { industry: school })).toContain("INDUSTRY TEMPLATE: SCHOOL / COACHING");
    expect(frontendPrompt("C", false, false, false, 0, { industry: school })).toMatch(/Home page sections, in order: hero with the institute name/);
    expect(backendPrompt("C", false, false, { industry: school })).toMatch(/seats are left/);
    expect(customizePrompt("backend", { idea: "x", instruction: "y", currentCode: "z", industry: school })).toMatch(/seats are left/);
    expect(customizePrompt("spec", { idea: "x", instruction: "y", currentCode: "z", industry: school })).not.toContain("INDUSTRY TEMPLATE");
    expect(frontendPrompt("C", false, false, false, 0, {})).not.toContain("INDUSTRY TEMPLATE");
  });
});

describe("the pipeline with a clinic idea", () => {
  it("the contract agent gets one more try naming what is missing; still missing -> a warning, not a failed build; blocks and rules reach the agents", async () => {
    const ai = scriptedAI();
    const r = await runBuildPipeline(
      { buildId: "b1", prompt: "A dental clinic in Indore where patients book appointments", tier: "STANDARD", deadline: Date.now() + 40 * 60_000 },
      { callAI: ai.callAI, emit: () => {}, log: { log: () => {}, error: () => {} }, sleep: async () => {} },
    );
    const contractCalls = ai.prompts.filter((p) => p.agent === "contract");
    expect(contractCalls).toHaveLength(2);
    expect(contractCalls[1].prompt).toMatch(/YOUR PREVIOUS ANSWER HAD THESE PROBLEMS[\s\S]*Section 5 \(Clinic \/ doctors\) is missing the entities: DoctorProfile or Doctor/);
    expect(r.warnings.some((w) => /Agent 1: Section 7 \(Clinic \/ doctors\) is missing the pages/.test(w))).toBe(true);
    expect(ai.prompts.find((p) => p.agent === "frontend")?.prompt).toContain("INDUSTRY TEMPLATE: CLINIC");
    expect(r.frontend).toContain("=== FILE: components/PlaceMap.tsx ===");
    expect(r.backend).toContain("=== FILE: lib/notify.ts ===");
    expect(r.frontend).toContain("bc-theme: ocean");
    expect(r.pagesPending).toBe(true); // /doctors, /appointments ... are written by the completion pass
  });
});
