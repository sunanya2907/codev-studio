// Accessibility (WCAG basics), SEO and page-weight checks of generated websites (lib/build/audit.ts, lib/seo.ts), and how the
// verify loop and the build pipeline use them.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { a11yErrors, a11yFindings, a11yFindingsOf, a11yIssues, auditMarkdown, pageBudgetKb, pageWeights, seoFindings, siteAudit } from "@/lib/build/audit";
import { A11Y_REPAIR_ROUNDS, failureReport, verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import type { RunnerReport, Sandbox, VerifyInput } from "@/lib/build/verify-types";
import type { CallAI } from "@/lib/build/ai-call";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { parseFiles, type GenFile } from "@/lib/files";
import { assembleProject } from "@/lib/project";
import { scaffoldFiles } from "@/lib/scaffold";
import { A11Y_SEO_RULES, PRIVATE_PREFIXES, pageTitle, publicRoutes, robotsSource, routeOfPage, seoFiles, siteDescription, sitemapSource } from "@/lib/seo";
import { completePagesPrompt, customizePrompt, frontendPrompt } from "@/lib/agents";
import { sampleProject } from "../scripts/sample-project";

const tsx = (content: string, path = "app/x/page.tsx"): GenFile => ({ path, content });
const rules = (content: string, path?: string) => a11yFindingsOf(tsx(content, path)).map((f) => f.rule);
const page = (jsx: string) => `"use client";\nimport Field, { Input } from "@/components/ui/Field";\nexport default function P() {\n  return (\n    <main>\n      <h1>Title</h1>\n      ${jsx}\n    </main>\n  );\n}\n`;

describe("accessibility rules", () => {
  it("images need alt text (alt=\"\" is fine for decoration); a dynamic alt is trusted", () => {
    expect(rules(page('<img src="/a.png" />'))).toEqual(["img-alt"]);
    expect(rules(page('<Image src="/a.png" width={1} height={1} />'))).toEqual(["img-alt"]);
    expect(rules(page('<img src="/a.png" alt="" />'))).toEqual([]);
    expect(rules(page("<img src={p.url} alt={p.name} />"))).toEqual([]);
  });

  it("form fields need a label: Field, <label> around, htmlFor + id, aria-label; a placeholder is not a label", () => {
    expect(rules(page('<input placeholder="Email" />'))).toEqual(["control-label"]);
    expect(rules(page('<Input placeholder="Email" />'))).toEqual(["control-label"]);
    expect(rules(page('<select><option>a</option></select>'))).toEqual(["control-label"]);
    expect(rules(page('<Field label="Email"><Input type="email" /></Field>'))).toEqual([]);
    expect(rules(page('<label>Email <input type="email" /></label>'))).toEqual([]);
    expect(rules(page('<><label htmlFor="em">Email</label><input id="em" /></>'))).toEqual([]);
    expect(rules(page('<><label htmlFor="other">Email</label><input id="em" /></>'))).toEqual(["control-label"]);
    expect(rules(page('<input aria-label="Search" />'))).toEqual([]);
    expect(rules(page('<input type="hidden" name="t" /><input type="submit" value="Go" />'))).toEqual([]);
    expect(rules(page("<input {...register('email')} />"))).toEqual([]); // spread props may carry the label: not guessed
  });

  it("buttons and links need a name: text, an expression, aria-label, or an image with alt", () => {
    expect(rules(page("<button onClick={close}><XIcon /></button>"))).toEqual(["button-name"]);
    expect(rules(page('<button aria-label="Close" onClick={close}><XIcon /></button>'))).toEqual([]);
    expect(rules(page("<button>Save</button><Button>{label}</Button>"))).toEqual([]);
    expect(rules(page('<Link href="/cart"><CartIcon /></Link>'))).toEqual(["link-name"]);
    expect(rules(page('<a href="https://x.com"><img src="/x.svg" alt="" /></a>'))).toEqual(["link-name"]);
    expect(rules(page('<a href="https://x.com"><img src="/x.svg" alt="X (Twitter)" /></a>'))).toEqual([]);
    expect(rules(page('<Link href="/"><span><b>Home</b></span></Link>'))).toEqual([]);
  });

  it("positive tabIndex and <html> without lang block; a clickable div and a page without a heading are hints", () => {
    expect(rules(page("<div tabIndex={2}>x</div>"))).toEqual(["tabindex-positive"]);
    expect(rules(page("<div tabIndex={-1}>x</div><div tabIndex={0}>y</div>"))).toEqual([]);
    expect(rules("export default function L({ children }) { return <html><body>{children}</body></html>; }", "app/layout.tsx")).toEqual(["html-lang"]);
    const hints = a11yFindingsOf(tsx('"use client";\nexport default function P() { return <main><div onClick={go}>Open</div></main>; }'));
    expect(hints.map((f) => [f.rule, f.blocking])).toEqual([["clickable-element", false], ["page-heading", false]]);
    expect(rules(page('<div role="button" tabIndex={0} onClick={go} onKeyDown={key}>Open</div>'))).toEqual([]);
    expect(rules('export default function P() { return <main><PageHeader title="Doctors" /></main>; }')).toEqual([]);
  });

  it("finds elements inside attributes and maps, with the right line", () => {
    const f = a11yFindingsOf(tsx(page("{items.map((i) => <img key={i.id} src={i.src} />)}\n      <Card footer={<button><Icon /></button>}>x</Card>")));
    expect(f.map((x) => [x.rule, x.line])).toEqual([["img-alt", 7], ["button-name", 8]]);
  });

  it("Build_Core's own components, blocks and the scaffold pass every blocking rule", () => {
    const own = [...Object.values(BLOCK_SOURCES).flatMap((b) => Object.entries(b).map(([path, content]) => ({ path, content }))), ...scaffoldFiles("Demo")];
    expect(own.flatMap(a11yFindingsOf).filter((f) => f.blocking)).toEqual([]);
  });

  it("only files the AI wrote are checked, and blocking findings become Fixer errors with file and line", () => {
    const files = [tsx('export default function B() { return <img src="/x" />; }', "components/ui/Button.tsx"), tsx(page('<img src="/a" />'))];
    const found = a11yFindings(files);
    expect(found.map((f) => f.file)).toEqual(["app/x/page.tsx"]);
    expect(a11yErrors(found)).toEqual([{ step: "accessibility", file: "app/x/page.tsx", line: 7, code: "img-alt", message: expect.stringContaining("alt"), fixable: true }]);
  });

  it("the quality repair pass gets one finding per file and rule, with the lines", () => {
    const fe = `=== FILE: app/x/page.tsx ===\n${page('<img src="/a" />\n      <img src="/b" />\n      <input />')}`;
    expect(a11yIssues(fe)).toEqual([
      { file: "app/x/page.tsx", message: expect.stringMatching(/^Accessibility \(line 7, 8\): Image without alt/) },
      { file: "app/x/page.tsx", message: expect.stringMatching(/^Accessibility \(line 9\): Form field without a label/) },
    ]);
  });
});

describe("SEO by code", () => {
  const paths = ["app/page.tsx", "app/about/page.tsx", "app/(shop)/products/page.tsx", "app/products/[id]/page.tsx", "app/admin/page.tsx", "app/admin/users/page.tsx", "app/dashboard/page.tsx", "app/login/page.tsx", "app/my-bookings/page.tsx", "app/api/items/route.ts", "app/layout.tsx"];

  it("routes of pages: groups dropped, files that are not pages ignored", () => {
    expect(routeOfPage("app/page.tsx")).toBe("/");
    expect(routeOfPage("app/(shop)/products/page.tsx")).toBe("/products");
    expect(routeOfPage("app/api/items/route.ts")).toBeNull();
    expect(routeOfPage("components/page.tsx")).toBeNull();
  });

  it("the sitemap lists only public, static pages; robots keeps search engines out of the private areas", () => {
    expect(publicRoutes(paths)).toEqual(["/", "/about", "/products"]);
    const sm = sitemapSource(publicRoutes(paths));
    expect(sm).toContain('const ROUTES: string[] = ["/","/about","/products"]');
    expect(sm).toContain("NEXT_PUBLIC_APP_URL");
    const rb = robotsSource();
    for (const p of ["/admin", "/dashboard", "/checkout", "/api/", "/my-"]) expect(rb).toContain(`"${p}`);
    expect(rb).toContain('sitemap: base + "/sitemap.xml"');
    expect(PRIVATE_PREFIXES).toContain("/account");
  });

  it("client pages get a title layout; server pages, the home page and folders with a layout do not; nothing the AI wrote is replaced", () => {
    const files: GenFile[] = [
      { path: "app/page.tsx", content: '"use client";\nexport default function H() { return null; }' },
      { path: "app/new-patient/page.tsx", content: '"use client";\nexport default function P() { return null; }' },
      { path: "app/about/page.tsx", content: 'export const metadata = { title: "About" };\nexport default function A() { return null; }' },
      { path: "app/shop/page.tsx", content: "'use client'\nexport default function S() { return null; }" },
      { path: "app/shop/layout.tsx", content: "export default function L({ children }) { return children; }" },
      { path: "app/robots.ts", content: "// the AI's own" },
    ];
    const out = seoFiles(files);
    expect(out.map((f) => f.path).sort()).toEqual(["app/new-patient/layout.tsx", "app/sitemap.ts"]);
    expect(out.find((f) => f.path === "app/new-patient/layout.tsx")!.content).toContain('export const metadata: Metadata = { title: "New Patient" }');
    expect(pageTitle("/doctors/[id]")).toBe("Doctors");
    expect(pageTitle("/")).toBeNull();
  });

  it("a description from the SRS (not a heading, not a table), at most 160 characters", () => {
    const spec = "# Software Requirements Specification: Sunrise Clinic\n\n## 1. Purpose\n\n| a | b |\nVersion: 1.0\n**Sunrise Clinic** lets patients in Pune book appointments with the clinic's doctors, see their prescriptions and pay online with UPI or card, without calling the front desk and waiting on hold for a long time every single time.\n";
    const d = siteDescription(spec, "Sunrise Clinic");
    expect(d.startsWith("Sunrise Clinic lets patients in Pune book appointments")).toBe(true);
    expect(d.length).toBeLessThanOrEqual(160);
    expect(d.endsWith("...")).toBe(true);
    expect(siteDescription("# X\n\n## Only headings", "X")).toBe("X: website");
  });

  it("an assembled project has the sitemap, robots, page titles and rich root metadata (no SEO findings)", () => {
    const spec = "# Corner Shop\n\nCorner Shop sells fresh vegetables and fruit from local farms with same-day delivery in the city.\n";
    const frontend = `=== FILE: app/page.tsx ===\n"use client";\nexport default function H() { return <main><h1>Shop</h1></main>; }\n\n=== FILE: app/products/page.tsx ===\n"use client";\nexport default function P() { return <main><h1>Products</h1></main>; }\n`;
    const p = assembleProject({ spec, qa: "", frontend, backend: "", database: "" });
    const get = (path: string) => p.files.find((f) => f.path === path)?.content ?? "";
    expect(get("app/sitemap.ts")).toContain('["/","/products"]');
    expect(get("app/robots.ts")).toContain("disallow");
    expect(get("app/products/layout.tsx")).toContain('title: "Products"');
    const layout = get("app/layout.tsx");
    expect(layout).toContain('title: { default: "Corner Shop", template: "%s | Corner Shop" }');
    expect(layout).toContain('description: "Corner Shop sells fresh vegetables');
    expect(layout).toContain("metadataBase: siteUrl()");
    expect(layout).toContain("openGraph:");
    expect(layout).toContain('<html lang="en">');
    expect(seoFindings(p.files)).toEqual([]);
  });

  it("a project the AI broke is reported: no metadata, no sitemap", () => {
    const f = seoFindings([{ path: "app/layout.tsx", content: "export default function L({ children }) { return <html lang=\"en\"><body>{children}</body></html>; }" }]);
    expect(f.map((x) => x.file)).toEqual(["app/layout.tsx", "app/sitemap.ts", "app/robots.ts"]);
    expect(f.every((x) => !x.blocking)).toBe(true);
  });

  it("the frontend agents (build, page completion, customize) are told the accessibility and SEO rules", () => {
    expect(frontendPrompt("srs", false, false, false, undefined, {})).toContain(A11Y_SEO_RULES);
    expect(customizePrompt("frontend", { idea: "x", instruction: "make it blue", currentCode: "z" })).toContain(A11Y_SEO_RULES);
    expect(customizePrompt("backend", { idea: "x", instruction: "y", currentCode: "z" })).not.toContain(A11Y_SEO_RULES);
    expect(completePagesPrompt("contract", [], [], "", {})).toContain(A11Y_SEO_RULES);
    expect(A11Y_SEO_RULES).toMatch(/Never write app\/sitemap\.ts/);
  });
});

describe("page weight budget", () => {
  const NODB: RunnerReport = JSON.parse(readFileSync("tests/fixtures/runner-reports/nodb.json", "utf8"));

  it("reads First Load JS per page from the real `next build` table (API routes and _not-found left out)", () => {
    const build = NODB.steps.find((s) => s.name === "build")!.output!;
    expect(pageWeights(build)).toEqual([{ route: "/", firstLoadKb: 103 }, { route: "/login", firstLoadKb: 104 }]);
    expect(pageWeights("└ ƒ /products/[id]   2.1 kB   1.2 MB\n├ ○ /tiny  120 B  900 B")).toEqual([{ route: "/products/[id]", firstLoadKb: 1228.8 }, { route: "/tiny", firstLoadKb: 0.9 }]);
  });

  it("pages over the budget are reported; the budget comes from PAGE_BUDGET_KB (never under 100 kB)", () => {
    expect(pageBudgetKb({})).toBe(250);
    expect(pageBudgetKb({ PAGE_BUDGET_KB: "180" })).toBe(180);
    expect(pageBudgetKb({ PAGE_BUDGET_KB: "5" })).toBe(100);
    const a = siteAudit(scaffoldFiles("Demo"), NODB, { PAGE_BUDGET_KB: "103.5" });
    expect(a.performance).toMatchObject({ measured: true, budgetKb: 103.5, overBudget: [{ route: "/login", firstLoadKb: 104 }] });
    expect(auditMarkdown(a)).toContain("/login loads 104 kB of JavaScript");
    expect(siteAudit([], null).performance.measured).toBe(false);
    expect(auditMarkdown(siteAudit([], null))).toContain("not measured");
  });
});

describe("accessibility in the verify loop", () => {
  const GOOD: RunnerReport = JSON.parse(readFileSync("tests/fixtures/runner-reports/nodb.json", "utf8"));
  const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;
  const sample = sampleProject("good");
  const parts = (home: string) => ({
    frontend: file("app/page.tsx", home) + file("app/login/page.tsx", sample.files.find((f) => f.path === "app/login/page.tsx")!.content),
    backend: file("app/api/items/route.ts", sample.files.find((f) => f.path === "app/api/items/route.ts")!.content),
    database: sample.files.find((f) => f.path === "prisma/schema.prisma")!.content,
  });
  const BAD = 'export default function Home() { return <main><h1>Hi</h1><img src="/a.png" /></main>; }';
  const OK = 'export default function Home() { return <main><h1>Hi</h1><img src="/a.png" alt="Our shop" /></main>; }';
  const run = (callAI: CallAI, over: Partial<VerifyLoopDeps> = {}) => {
    const runs: GenFile[][] = [];
    const sandbox: Sandbox = { name: "fake", requiresDatabase: false, verify: async (i: VerifyInput) => (runs.push(i.files), GOOD) };
    const d: VerifyLoopDeps = { sandbox, callAI, emit: () => {}, deadline: Date.now() + 3_600_000, log: { log: () => {}, error: () => {} }, sleep: async () => {}, ...over };
    return { runs, d };
  };

  it("an image without alt is repaired BEFORE sandbox time is spent; the Fixer gets file, line and rule", async () => {
    const prompts: string[] = [];
    const { runs, d } = run(async (p) => (prompts.push(p), file("app/page.tsx", OK)));
    const o = await verifyAndRepair({ spec: "x", parts: parts(BAD) }, d);
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(runs).toHaveLength(1);
    expect(o.rounds[0]).toMatchObject({ ok: false, steps: [{ name: "accessibility", status: "failed" }], fixed: ["app/page.tsx"] });
    expect(prompts[0]).toContain("app/page.tsx:1 [accessibility img-alt]");
    expect(o.audit).toMatchObject({ accessibility: { blocking: 0 }, performance: { measured: true } });
  });

  it(`a problem the Fixer cannot fix costs at most ${A11Y_REPAIR_ROUNDS} rounds, then the build is checked and delivered with the finding reported`, async () => {
    let calls = 0;
    const { runs, d } = run(async () => (calls++, file("app/page.tsx", BAD)));
    const o = await verifyAndRepair({ spec: "x", parts: parts(BAD) }, d);
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(calls).toBe(A11Y_REPAIR_ROUNDS);
    expect(runs).toHaveLength(1);
    expect(o.audit!.accessibility.blocking).toBe(1);
    expect(auditMarkdown(o.audit!)).toContain("1 problem(s) that must be fixed");
  });

  it("with no repair round left, accessibility never stops the check (maxRepairs 0)", async () => {
    const { runs, d } = run(async () => {
      throw new Error("the AI must not be called");
    }, { maxRepairs: 0 });
    const o = await verifyAndRepair({ spec: "x", parts: parts(BAD) }, d);
    expect(o.status).toBe("passed");
    expect(runs).toHaveLength(1);
  });

  it("a failed build's report includes the audit", async () => {
    const sandbox: Sandbox = { name: "fake", requiresDatabase: false, verify: async () => JSON.parse(readFileSync("tests/fixtures/runner-reports/type-error.json", "utf8")) };
    const o = await verifyAndRepair({ spec: "x", parts: parts(OK) }, { sandbox, callAI: async () => "", emit: () => {}, deadline: Date.now() + 3_600_000, maxRepairs: 0, log: { log: () => {}, error: () => {} } });
    expect(o.status).toBe("unfixed");
    expect(failureReport(o)).toContain("## Accessibility, SEO and speed");
  });

  it("the sample project has no blocking findings (the check does not fail good code)", () => {
    expect(a11yFindings(sample.files).filter((f) => f.blocking)).toEqual([]);
    expect(parseFiles("", "app/page.tsx")).toEqual([]);
  });
});
