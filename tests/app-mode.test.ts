// Website or App (lib/app-mode.ts): App builds are the same full-stack project shaped as a mobile app, with a bottom tab bar written
// by code from the pages that exist. They cost 6 tokens (advanced 8) and are for paid plans. The tab bar's real compile check runs in
// tests/scaffold-build.test.ts (SMOKE_BUILD=1).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { parsePayload } from "@/lib/build/job-runner";
import { scriptedAI } from "./fixtures/scripted-ai";
import {
  APP_RULES_CONTRACT,
  APP_RULES_FRONTEND,
  APP_TABBAR_PATH,
  appTabBarSource,
  appTabs,
  applyAppMode,
  isAppFrontend,
  isAppProject,
  pageRoutesOf,
  parseBuildKind,
  tabLabel,
  TAB_ICONS,
  withTabBar,
} from "@/lib/app-mode";
import { ADVANCED_APP_BUILD_COST, ADVANCED_BUILD_COST, APP_BUILD_COST, BUILD_COST, buildCostFor } from "@/lib/plans";
import { assembleProject, fixerProtectedPaths } from "@/lib/project";
import { contractPrompt, customizePrompt, frontendPrompt, srsPrompt } from "@/lib/agents";
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";

const pages = (...routes: string[]): GenFile[] => routes.map((r) => ({ path: r === "/" ? "app/page.tsx" : `app${r}/page.tsx`, content: "export default function P() { return null; }" }));
const blob = (files: GenFile[]) => serializeFiles(files);
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const DB = `datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n`;

describe("price and plan", () => {
  it("an App build costs 6 tokens (advanced 8); a website stays 5 (advanced 7)", () => {
    expect([BUILD_COST, ADVANCED_BUILD_COST, APP_BUILD_COST, ADVANCED_APP_BUILD_COST]).toEqual([5, 7, 6, 8]);
    expect(buildCostFor("website", false)).toBe(5);
    expect(buildCostFor("website", true)).toBe(7);
    expect(buildCostFor("app", false)).toBe(6);
    expect(buildCostFor("app", true)).toBe(8);
  });

  it("anything but 'app' is a website (old jobs, junk)", () => {
    expect(parseBuildKind("app")).toBe("app");
    for (const v of ["website", undefined, null, "APP", "game", 1]) expect(parseBuildKind(v)).toBe("website");
    expect(parsePayload({ prompt: "x", tier: "PRO", cost: 6, tokenBalance: 1, kind: "app" })?.kind).toBe("app");
    expect(parsePayload({ prompt: "x", tier: "PRO", cost: 5, tokenBalance: 1 })?.kind).toBe("website");
  });

  it("the build API refuses an App build on the Free plan BEFORE charging, and charges the app price otherwise", () => {
    const src = read("app/api/orchestrate/route.ts");
    const refuse = src.indexOf('code: "APP_NEEDS_PLAN"');
    const charge = src.indexOf("reserveTokens(userId, buildCost)");
    expect(refuse).toBeGreaterThan(0);
    expect(charge).toBeGreaterThan(refuse);
    expect(src).toMatch(/if \(kind === "app" && user\.tier === "FREE"\)/);
    expect(src).toContain("const buildCost = buildCostFor(kind, advanced);");
    expect(src).toMatch(/payload: \{ prompt, tier: user\.tier, cost: buildCost, tokenBalance: balanceAfterReserve, kind \}/);
  });
});

describe("the bottom tab bar", () => {
  it("takes Home, up to 3 main sections and the profile page; never sign-in, admin, legal, marketing or dynamic pages", () => {
    const files = pages("/", "/login", "/register", "/admin", "/admin/orders", "/about", "/privacy", "/checkout", "/menu", "/orders", "/orders/[id]", "/cart", "/(shop)/products", "/profile", "/@modal/x");
    expect(pageRoutesOf(files)).not.toContain("/orders/[id]");
    expect(pageRoutesOf(files)).toContain("/products"); // route group removed
    const tabs = appTabs(files);
    expect(tabs.map((t) => t.href)).toEqual(["/", "/orders", "/menu", "/products", "/profile"]);
    expect(tabs.map((t) => t.label)).toEqual(["Home", "Orders", "Menu", "Products", "Profile"]);
    expect(tabs.map((t) => t.icon)).toEqual(["Home", "Package", "UtensilsCrossed", "ShoppingBag", "User"]);
  });

  it("uses other top-level sections when there are no well-known ones, and at most 5 tabs", () => {
    const tabs = appTabs(pages("/", "/zeta", "/alpha", "/beta", "/gamma", "/delta", "/settings"));
    expect(tabs).toHaveLength(5);
    expect(tabs.map((t) => t.href)).toEqual(["/", "/alpha", "/beta", "/delta", "/settings"]);
    expect(tabs.at(-1)?.icon).toBe("Settings");
    expect(appTabs(pages("/"))).toHaveLength(1); // one tab: the bar hides itself (TABS.length > 1)
    // with room to spare, sign-in, admin, legal and marketing pages are still never tabs
    const few = appTabs(pages("/", "/login", "/register", "/forgot-password", "/admin", "/privacy", "/terms", "/about", "/contact", "/pricing", "/checkout", "/profile"));
    expect(few.map((t) => t.href)).toEqual(["/", "/profile"]);
  });

  it("has short labels", () => {
    expect(tabLabel("/my-orders")).toBe("Orders");
    expect(tabLabel("/order-history")).toBe("Order"); // too long for a tab: the first word
    expect(tabLabel("/my-cart")).toBe("Cart");
    expect(tabLabel("/appointments")).toBe("Appointment");
    expect(tabLabel("/class-schedule-and-timetable")).toBe("Class");
  });

  it("is a phone-friendly, accessible component that imports only the icons it uses", () => {
    const src = appTabBarSource(appTabs(pages("/", "/orders", "/profile")));
    expect(src).toContain('import { Home, Package, User } from "lucide-react";');
    expect(src).toContain('aria-label="Main"');
    expect(src).toContain('aria-current={active ? "page" : undefined}');
    expect(src).toContain("minHeight: 64"); // tap targets
    expect(src).toContain("env(safe-area-inset-bottom)"); // iPhone home bar
    expect(src).toMatch(/HIDDEN = \/\^\\\/\(admin\|login/); // hidden on admin and sign-in screens
    expect(src).toContain('setProperty("--app-bottom"'); // keeps the install card above the bar
    expect(assembleProject({ spec: "# A", qa: "", flow: "", frontend: "", backend: "", database: DB }).files.find((f) => f.path === "components/PwaRegister.tsx")?.content).toContain("var(--app-bottom, 0px)");
    for (const icon of TAB_ICONS) expect(icon).toMatch(/^[A-Z][A-Za-z]+$/);
  });

  it("is written by applyAppMode, again when pages change, and marks the project as an App build", () => {
    const first = applyAppMode(blob(pages("/", "/orders")));
    expect(isAppFrontend(first)).toBe(true);
    expect(isAppFrontend(blob(pages("/", "/orders")))).toBe(false);
    expect(applyAppMode(first)).toBe(first); // idempotent
    const more = applyAppMode(blob([...parseFiles(first, "app/page.tsx"), ...pages("/profile")]));
    expect(parseFiles(more, "app/page.tsx").filter((f) => f.path === APP_TABBAR_PATH)).toHaveLength(1);
    expect(more).toContain('{ href: "/profile", label: "Profile", icon: User }');
    // a file with that name but without the marker (e.g. an AI component in a website) does not make an app
    expect(isAppFrontend(`=== FILE: ${APP_TABBAR_PATH} ===\nexport default function X() { return null; }`)).toBe(false);
  });
});

describe("App builds in the project", () => {
  const AI_LAYOUT = `import "./globals.css";\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`;
  const project = (frontend: string) => assembleProject({ spec: "# Cafe App", qa: "", flow: "", frontend, backend: "", database: DB });

  it("the layout shows the tab bar (also a layout the AI wrote); a website gets none", () => {
    const app = project(applyAppMode(blob([...pages("/", "/orders", "/profile"), { path: "app/layout.tsx", content: AI_LAYOUT }])));
    expect(isAppProject(app.files)).toBe(true);
    const layout = app.files.find((f) => f.path === "app/layout.tsx")!.content;
    expect(layout).toContain('import AppTabBar from "@/components/AppTabBar";');
    expect(layout).toMatch(/<AppTabBar \/>\n(<PwaRegister \/>\n)?<\/body>|<PwaRegister \/>\n<AppTabBar \/>\n<\/body>/);
    const scaffoldLayout = project(applyAppMode(blob(pages("/", "/orders")))).files.find((f) => f.path === "app/layout.tsx")!.content;
    expect(scaffoldLayout).toContain("<AppTabBar />");
    const site = project(blob([...pages("/", "/orders"), { path: "app/layout.tsx", content: AI_LAYOUT }]));
    expect(isAppProject(site.files)).toBe(false);
    expect(site.files.find((f) => f.path === "app/layout.tsx")!.content).not.toContain("AppTabBar");
    expect(withTabBar(layout)).toEqual({ content: layout, added: false }); // never twice
  });

  it("the Fixer may not change the tab bar", () => {
    expect(fixerProtectedPaths("Cafe App").has(APP_TABBAR_PATH)).toBe(true);
  });
});

describe("agent rules", () => {
  it("App builds tell the agents to make app screens; websites do not", () => {
    expect(contractPrompt("a cafe", false, false, { app: true })).toContain(APP_RULES_CONTRACT.trim());
    expect(contractPrompt("a cafe")).not.toContain("APP MODE");
    expect(srsPrompt("a cafe", false, false, "", { app: true })).toContain("APP MODE");
    expect(frontendPrompt("contract", false, false, false, 0, { app: true })).toContain(APP_RULES_FRONTEND.trim());
    expect(frontendPrompt("contract", false, false, false, 0, {})).not.toContain("APP MODE");
    expect(customizePrompt("frontend", { idea: "a cafe", instruction: "x", currentCode: "", app: true })).toContain("APP MODE");
    expect(customizePrompt("frontend", { idea: "a cafe", instruction: "x", currentCode: "" })).not.toContain("APP MODE");
  });

  it("the build questions and the page-completion step know about apps", () => {
    expect(read("app/api/clarify/route.ts")).toMatch(/body\.kind === "app" \? APP_QUESTION_NOTE : ""/);
    const complete = read("app/api/orchestrate/complete/route.ts");
    expect(complete).toContain("const app = isAppFrontend(row.frontend);");
    expect(complete).toContain("if (app) frontend = applyAppMode(frontend);");
    const route = read("app/api/orchestrate/route.ts");
    expect(route).toContain('if (agent === "frontend" && app) updatedCode = applyAppMode(updatedCode);');
  });
});

describe("the pipeline", () => {
  const quiet = { log: () => {}, error: () => {} };
  const build = async (tier: string, kind?: "website" | "app") => {
    const ai = scriptedAI({});
    const r = await runBuildPipeline({ buildId: "b1", prompt: "a corner shop with products, cart and admin", tier, kind, deadline: Date.now() + 40 * 60_000 }, { callAI: ai.callAI, emit: () => {}, log: quiet, sleep: async () => {} });
    return { r, ai };
  };

  it("a paid App build gets the app rules and the tab bar", async () => {
    const { r, ai } = await build("STANDARD", "app");
    expect(isAppFrontend(r.frontend)).toBe(true);
    expect(ai.prompts.find((p) => p.agent === "contract")?.prompt).toContain("APP MODE");
    expect(ai.prompts.filter((p) => p.agent === "frontend").every((p) => p.prompt.includes("APP MODE"))).toBe(true);
  });

  it("a website build, and an App request on the Free plan, stay websites", async () => {
    for (const [tier, kind] of [["STANDARD", "website"], ["STANDARD", undefined], ["FREE", "app"]] as const) {
      const { r, ai } = await build(tier, kind);
      expect(isAppFrontend(r.frontend), `${tier} ${kind}`).toBe(false);
      expect(ai.prompts.some((p) => p.prompt.includes("APP MODE"))).toBe(false);
    }
  });
});

describe("the studio", () => {
  it("the builder offers Website or App, shows each price, and opens with ?kind=app", () => {
    // the Website / App switch lives in the first screen's chat box (app/orchestrate/editor/IdeaComposer.tsx)
    const editor = read("app/orchestrate/EditorClient.tsx") + read("app/orchestrate/editor/IdeaComposer.tsx");
    expect(editor).toContain('role="radiogroup" aria-label="What to build"');
    expect(editor).toContain("aria-checked={buildKind === kind}");
    expect(editor).toContain("body: JSON.stringify({ prompt: finalPrompt, advanced, kind: buildKind })");
    expect(editor).toContain("const buildCost = buildCostFor(buildKind, false);");
    expect(editor).toMatch(/if \(appNeedsPlan\) \{\s*setShowPricingModal\(true\)/);
    expect(read("app/orchestrate/page.tsx")).toContain("initialKind={parseBuildKind((await searchParams).kind)}");
  });

  it("the home page has 'Build a website' and 'Build an app'", () => {
    const landing = read("components/Landing.tsx");
    expect(landing).toContain("Build a website");
    expect(landing).toContain("Build an app");
    expect(landing).toContain('current ? "/orchestrate?kind=app" : "#start"');
    expect(landing).toContain('signIn("google", { callbackUrl: studioUrl() })');
  });
});
