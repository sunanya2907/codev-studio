// The builder's new screens and the App build's own agents:
// - the first screen is one centred chat box; while a build runs only the progress shows; the editor and the Live Preview
//   appear when the build is done (app/orchestrate/EditorClient.tsx, editor/IdeaComposer.tsx, editor/AgentTabs.tsx)
// - the "Multi-Agent Pipeline" list in the sidebar is gone; the agents are tabs above the code
// - the idea box has no visible limit; a hidden cap of 10,000 characters (lib/prompt-limits.ts) on the client and the server
// - an App build has app agents: app rules for the API and the database, phone checks in the code before sandbox time is
//   spent (lib/build/app-checks.ts), the browser check at phone size (sandbox/browser.mjs), app names in the progress panel
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import IdeaComposer from "@/app/orchestrate/editor/IdeaComposer";
import AgentTabs from "@/app/orchestrate/editor/AgentTabs";
import { AGENTS, agentsFor } from "@/app/orchestrate/editor/agents";
import { ADVANCED_PROMPT_MAX, BUILD_PROMPT_MAX, ENHANCED_MAX_CHARS, IDEA_MAX_CHARS } from "@/lib/prompt-limits";
import { APP_RULES_BACKEND, APP_RULES_DATABASE, applyAppMode } from "@/lib/app-mode";
import { backendPrompt, customizePrompt, databasePrompt } from "@/lib/agents";
import { APP_RULE_MESSAGES, appErrors, appFindings, appFindingsOf } from "@/lib/build/app-checks";
import { APP_REPAIR_ROUNDS, verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import type { RunnerReport, Sandbox, VerifyInput } from "@/lib/build/verify-types";
import type { CallAI } from "@/lib/build/ai-call";
import { serializeFiles, type GenFile } from "@/lib/files";
import { appWords, applyProgress, newProgress, progressView, type ProgressEvent } from "@/lib/build-progress";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { scriptedAI } from "./fixtures/scripted-ai";
import { sampleProject } from "../scripts/sample-project";
// @ts-expect-error a plain .mjs module of the sandbox (no types)
import { contextOptions, isAppBuild, PHONE_VIEWPORT } from "../sandbox/browser.mjs";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

// ---- element-tree helpers (the two pieces have no hooks: they are called as plain functions) ----
type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function text(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (isValidElement(node)) return text((node as El).props.children);
  return "";
}
function all(node: ReactNode, pred: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => all(n, pred, out));
  else if (isValidElement(node)) {
    const el = node as El;
    if (pred(el)) out.push(el);
    all(el.props.children, pred, out);
  }
  return out;
}
const press = (el: El) => (el.props.onClick as () => void)();
const clickable = (node: ReactNode, label: string) => {
  const hits = all(node, (el) => typeof el.props.onClick === "function" && text(el).includes(label));
  if (!hits.length) throw new Error(`nothing clickable with "${label}"`);
  return hits[hits.length - 1];
};

const composerProps = (over: Record<string, unknown> = {}) => ({
  buildKind: "website",
  onKind: vi.fn(),
  prompt: "A bakery shop",
  onPrompt: vi.fn(),
  promptRef: { current: null },
  maxChars: IDEA_MAX_CHARS,
  busy: false,
  isAsking: false,
  isGenerating: false,
  isEnhancing: false,
  billingReady: true,
  appNeedsPlan: false,
  tokenBalance: 20,
  buildCost: 5,
  advancedCost: 7,
  onBuild: vi.fn(),
  onEnhance: vi.fn(),
  onVoice: vi.fn(),
  ...over,
});
const composer = (over: Record<string, unknown> = {}) => {
  const p = composerProps(over);
  return { p, tree: IdeaComposer(p as never) as ReactNode };
};

describe("the first screen: one centred chat box", () => {
  it("builds, builds advanced, enhances, talks and switches Website / App", () => {
    const { p, tree } = composer();
    press(clickable(tree, "Build Website (5 Tokens)"));
    expect(p.onBuild).toHaveBeenCalledWith(false);
    press(clickable(tree, "Advanced Build"));
    expect(p.onBuild).toHaveBeenCalledWith(true);
    press(all(tree, (el) => el.props["aria-label"] === "Enhance prompt with AI")[0]);
    expect(p.onEnhance).toHaveBeenCalled();
    press(all(tree, (el) => String(el.props["aria-label"] ?? "").startsWith("Talk to build"))[0]);
    expect(p.onVoice).toHaveBeenCalled();
    press(clickable(tree, "App"));
    expect(p.onKind).toHaveBeenCalledWith("app");
  });

  it("no visible length limit: no counter and no maxLength; a pasted book is cut at the hidden cap", () => {
    const { p, tree } = composer();
    const box = all(tree, (el) => el.type === "textarea")[0];
    expect(box.props.maxLength).toBeUndefined();
    expect(text(tree)).not.toMatch(/\/\s*1000|\d+\s*\/\s*\d+/);
    (box.props.onChange as (e: unknown) => void)({ target: { value: "x".repeat(IDEA_MAX_CHARS + 500) } });
    expect((p.onPrompt as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(IDEA_MAX_CHARS);
    (box.props.onChange as (e: unknown) => void)({ target: { value: "y".repeat(2500) } }); // far over the old 1000
    expect((p.onPrompt as ReturnType<typeof vi.fn>).mock.calls[1][0]).toHaveLength(2500);
  });

  it("App: its own heading, placeholder and the app agents; a website shows no agent list", () => {
    const app = renderToStaticMarkup(createElement(IdeaComposer, composerProps({ buildKind: "app", buildCost: 6 }) as never));
    expect(app).toContain("What app do you want to build?");
    expect(app).toContain("Build App (6 Tokens)");
    for (const role of ["App Spec", "App Screens", "App API", "App Data", "Mobile QA &amp; Security"]) expect(app).toContain(role);
    expect(app).toContain("390 × 844");
    const site = renderToStaticMarkup(createElement(IdeaComposer, composerProps() as never));
    expect(site).toContain("What do you want to build?");
    expect(site).not.toContain('data-testid="app-agents"');
  });

  it("busy: the buttons are disabled; a free user sees that apps need a plan", () => {
    const { tree } = composer({ busy: true, isGenerating: true });
    expect(clickable(tree, "Starting your agents...").props.disabled).toBe(true);
    expect(clickable(tree, "Advanced Build").props.disabled).toBe(true);
    const free = renderToStaticMarkup(createElement(IdeaComposer, composerProps({ buildKind: "app", appNeedsPlan: true }) as never));
    expect(free).toContain("Upgrade to Build Apps");
    expect(free).toContain("Apps are part of the paid plans");
  });
});

describe("the agents are tabs of a finished build", () => {
  it("clicking a tab selects that agent; free plan shows each as locked", () => {
    const onSelect = vi.fn();
    const tree = AgentTabs({ agents: AGENTS, activeIndex: 0, onSelect, locked: true }) as ReactNode;
    const tabs = all(tree, (el) => el.props.role === "tab");
    expect(tabs).toHaveLength(AGENTS.length);
    expect(tabs[0].props["aria-selected"]).toBe(true);
    press(clickable(tree, "Backend API"));
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(all(tree, (el) => el.props["aria-label"] === "Locked on Free Plan")).toHaveLength(AGENTS.length);
    const paid = AgentTabs({ agents: AGENTS, activeIndex: 1, onSelect, locked: false }) as ReactNode;
    expect(all(paid, (el) => el.props["aria-label"] === "Locked on Free Plan")).toHaveLength(0);
  });

  it("an App build's agents have app names and app customize boxes; a website's stay the same", () => {
    expect(agentsFor("website")).toBe(AGENTS);
    const app = agentsFor("app");
    expect(app.map((a) => a.key)).toEqual(AGENTS.map((a) => a.key));
    expect(app.map((a) => a.role)).toEqual(["App Spec", "App Screens", "App API", "App Data", "Mobile QA & Security", ""]);
    expect(app[1].placeholder).toMatch(/screen, the tab bar/);
    expect(app[1].buttonLabel).toBe("Customize Screens");
  });
});

describe("the editor's three screens", () => {
  const src = read("app/orchestrate/EditorClient.tsx");
  it("start = chat box only, building = progress only, result = editor and preview", () => {
    expect(src).toContain('const view: "start" | "building" | "result" = isBuilding ? "building" : currentHistoryId ? "result" : "start";');
    expect(src).toMatch(/\{view === "start" && \([\s\S]*?<IdeaComposer/);
    expect(src).toMatch(/\{view === "building" && \([\s\S]*?<BuildProgress inline/);
    expect(src).toMatch(/\{view === "result" && \(\s*<main/);
    // the progress is not an overlay over the editor any more, and the old second column is gone
    expect(src).not.toMatch(/\{isBuilding && <BuildProgress/);
    expect(src).not.toContain("SECOND COLUMN");
    expect(src).not.toContain("5-Agent Autonomous Architecture");
  });

  it("the pipeline list is removed for good; the agents are tabs above the code", () => {
    expect(fs.existsSync(path.join(__dirname, "../app/orchestrate/editor/AgentPipeline.tsx"))).toBe(false);
    expect(src).not.toMatch(/AgentPipeline|pipelineOpen/);
    expect(src).toContain('<AgentTabs agents={agents} activeIndex={activeAgentIndex} onSelect={setActiveAgentIndex} locked={tier === "FREE"} />');
  });

  it("no 1000 limit anywhere in the editor; the hidden cap is the shared constant", () => {
    expect(src).not.toMatch(/maxLength=\{1000\}|\/1000|slice\(0, 1000\)/);
    expect(src).toContain("setPrompt(data.prompt.slice(0, IDEA_MAX_CHARS))");
    expect(src).toContain("onApply={(text) => setPrompt(text.slice(0, IDEA_MAX_CHARS))}");
  });

  it("an App build is shown at phone size and with its own agents and progress words", () => {
    expect(src).toContain('const projectKind: BuildKind = currentHistoryId && !isBuilding ? (isAppFrontend(buffers.frontend) ? "app" : "website") : buildKind;');
    expect(src).toContain("const agents = agentsFor(projectKind);");
    expect(src).toMatch(/projectKind === "app" && !previewFull \? \([\s\S]*?data-testid="phone-frame" className="w-\[390px\] max-w-full h-full max-h-\[844px\]/);
  });

  it("the first screen renders on the server without the editor", async () => {
    vi.resetModules();
    vi.doMock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/orchestrate" }));
    vi.doMock("next-auth/react", () => ({ signOut: vi.fn() }));
    const { renderToString } = await import("react-dom/server");
    const { default: EditorClient } = await import("@/app/orchestrate/EditorClient");
    const html = renderToString(createElement(EditorClient, { userName: "Asha", userEmail: "asha@example.com", userImage: null, isAdmin: false }));
    expect(html).toContain("What do you want to build?");
    expect(html).not.toMatch(/Code Editor|Live Preview|Export ZIP|Multi-Agent Pipeline/);
  });
});

describe("the hidden prompt cap (10,000 characters) on the server", () => {
  it("one shared limit, used by every route that takes an idea", () => {
    expect(IDEA_MAX_CHARS).toBe(10_000);
    expect(BUILD_PROMPT_MAX).toBe(12_000);
    expect(ADVANCED_PROMPT_MAX).toBe(16_000);
    expect(ENHANCED_MAX_CHARS).toBeGreaterThan(1000);
    const orch = read("app/api/orchestrate/route.ts");
    expect(orch).toContain("const MAX_PROMPT_LENGTH = BUILD_PROMPT_MAX;");
    expect(orch).toContain("const MAX_ADVANCED_PROMPT_LENGTH = ADVANCED_PROMPT_MAX;");
    expect(read("app/api/clarify/route.ts")).toContain("const MAX_PROMPT = IDEA_MAX_CHARS;");
    const enhance = read("app/api/enhance/route.ts");
    expect(enhance).toContain("const MAX_IN = IDEA_MAX_CHARS;");
    expect(enhance).toContain("const MAX_OUT = ENHANCED_MAX_CHARS;");
  });
});

describe("the App build's agents", () => {
  it("the API and database agents get the app rules only for an App build (build and customize)", () => {
    const srs = "## 5. Data Model\nOrder\n## 6. API\nGET /api/orders";
    expect(backendPrompt(srs, false, false, { app: true })).toContain(APP_RULES_BACKEND);
    expect(backendPrompt(srs, false, false, {})).not.toContain("APP MODE");
    expect(databasePrompt(srs, false, false, { app: true })).toContain(APP_RULES_DATABASE);
    expect(databasePrompt(srs, false, false, {})).not.toContain("APP MODE");
    expect(customizePrompt("backend", { idea: "a cafe", instruction: "x", currentCode: "", app: true })).toContain(APP_RULES_BACKEND);
    expect(customizePrompt("database", { idea: "a cafe", instruction: "x", currentCode: "", app: true })).toContain(APP_RULES_DATABASE);
    expect(customizePrompt("backend", { idea: "a cafe", instruction: "x", currentCode: "" })).not.toContain("APP MODE");
    // never a new field the other agents do not know: the shapes stay the contract's
    expect(APP_RULES_BACKEND).toMatch(/double tap/);
    expect(APP_RULES_BACKEND).toMatch(/401 JSON/);
    expect(APP_RULES_DATABASE).toMatch(/Do not add fields/);
  });

  it("a real App build sends the app rules to the API and database agents; a website build does not", async () => {
    const quiet = { log: () => {}, error: () => {} };
    const run = async (kind: "website" | "app") => {
      const ai = scriptedAI({});
      await runBuildPipeline({ buildId: "b1", prompt: "a corner cafe with a menu, orders and admin", tier: "STANDARD", kind, deadline: Date.now() + 40 * 60_000 }, { callAI: ai.callAI, emit: () => {}, log: quiet, sleep: async () => {} });
      return ai.prompts;
    };
    const app = await run("app");
    expect(app.find((p) => p.agent === "backend")?.prompt).toContain(APP_RULES_BACKEND);
    expect(app.find((p) => p.agent === "database")?.prompt).toContain(APP_RULES_DATABASE);
    const site = await run("website");
    expect(site.find((p) => p.agent === "backend")?.prompt).not.toContain("APP MODE");
    expect(site.find((p) => p.agent === "database")?.prompt).not.toContain("APP MODE");
  });

  it("the progress panel names the app agents and says 'app'", () => {
    let s = newProgress(1_000);
    let seq = 0;
    for (const agent of ["spec", "frontend", "backend", "database"]) s = applyProgress(s, { seq: ++seq, type: "agent", agent, status: "start" } as ProgressEvent, 2_000);
    const app = progressView(s, 3_000, { free: false, app: true });
    const names = app.rows.map((r) => r.name);
    for (const n of ["Agent 1 · App Spec", "Agent 2 · App Screens", "Agent 3 · App API", "Agent 4 · App Data", "Checking your app", "Mobile QA & security report"]) expect(names).toContain(n);
    expect(app.rows.find((r) => r.key === "frontend")!.detail).toBe("Building the app screens and the bottom tab bar");
    expect(app.now + app.announce).not.toMatch(/\(SRS\)|\(Frontend\)|your site/);
    const site = progressView(s, 3_000, { free: false });
    expect(site.rows.map((r) => r.name)).toContain("Agent 2 · Frontend");
    expect(appWords("Your site is saved. Checking the repaired site... Adding the remaining pages of your website...")).toBe("Your app is saved. Checking the repaired app... Adding the remaining screens of your app...");
    expect(appWords("Agent 4 started (Database)")).toBe("Agent 4 started (App Data)");
    expect(appWords("Agents 2, 3 and 4 are working at the same time: pages, backend and database...")).toBe("Agents 2, 3 and 4 are working at the same time: screens, backend and database...");
    expect(appWords("Starting your site and opening every page")).toBe("Starting your app and opening every screen");
  });
});

describe("phone checks in the code (App builds)", () => {
  const f = (p: string, content: string): GenFile => ({ path: p, content });
  const rules = (file: GenFile) => appFindingsOf(file).map((x) => x.rule);

  it("finds each phone bug", () => {
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <input aria-label="Name" className="w-full text-sm" />; }'))).toEqual(["app-input-zoom"]);
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <Textarea aria-label="Note" className="text-[14px]" />; }'))).toEqual(["app-input-zoom"]);
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <main className="min-h-screen p-4">x</main>; }'))).toEqual(["app-viewport-height"]);
    expect(rules(f("app/globals.css", "body { min-height: 100vh; }"))).toEqual(["app-viewport-height"]);
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <div className="group"><button className="opacity-0 group-hover:opacity-100">Delete</button></div>; }'))).toEqual(["app-hover-only"]);
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <div className="hidden group-hover:flex"><a href="/x">Edit</a></div>; }'))).toEqual(["app-hover-only"]);
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <div className={`w-[600px] ${x}`}>x</div>; }'))).toEqual(["app-fixed-width"]);
    expect(rules(f("app/a/page.tsx", 'export default function P() { return <div className="min-w-[30rem]">x</div>; }'))).toEqual(["app-fixed-width"]);
  });

  it("leaves the right way alone", () => {
    const ok = [
      '<input aria-label="Name" className="text-base sm:text-sm" />',
      '<input type="checkbox" aria-label="Done" className="text-sm" />',
      '<main className="min-h-dvh md:min-h-screen">x</main>',
      '<div className="group"><button className="opacity-100 md:opacity-0 md:group-hover:opacity-100">Delete</button></div>',
      '<div className="group"><button className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">Delete</button></div>',
      '<div className="group"><span className="opacity-0 group-hover:opacity-100">decoration</span></div>',
      '<div className="overflow-x-auto"><table className="min-w-[640px]"><tbody /></table></div>',
      '<div className="w-full max-w-[600px] md:w-[600px]">x</div>',
    ];
    for (const jsx of ok) expect(rules(f("app/a/page.tsx", `export default function P() { return ${jsx}; }`)), jsx).toEqual([]);
    expect(rules(f("app/globals.css", "body { min-height: 100dvh; }"))).toEqual([]);
  });

  it("files the Fixer may not change are not checked; errors go to the Fixer with what to do", () => {
    const files = [f("components/ui/Field.tsx", '<input className="text-sm" />'), f("app/a/page.tsx", 'export default function P() { return <main className="h-screen">x</main>; }')];
    const found = appFindings(files);
    expect(found.map((x) => x.file)).toEqual(["app/a/page.tsx"]);
    expect(appErrors(found)).toEqual([{ step: "phone", file: "app/a/page.tsx", line: 1, code: "app-viewport-height", message: APP_RULE_MESSAGES["app-viewport-height"], fixable: true }]);
    expect(APP_RULE_MESSAGES["app-viewport-height"]).toMatch(/min-h-dvh/);
  });
});

describe("the verify loop runs the phone checks for App builds only", () => {
  const sample = sampleProject("good");
  const file = (p: string, body: string) => `=== FILE: ${p} ===\n${body}\n\n`;
  const GOOD: RunnerReport = JSON.parse(read("tests/fixtures/runner-reports/nodb.json"));
  const homeFixed = 'export default function Home() { return <main className="min-h-dvh"><h1>Home</h1></main>; }';
  const homeBad = 'export default function Home() { return <main className="min-h-screen"><h1>Home</h1></main>; }';
  const partsWith = (home: string, app: boolean) => {
    const frontend = file("app/page.tsx", home) + file("app/login/page.tsx", sample.files.find((x) => x.path === "app/login/page.tsx")!.content);
    return {
      frontend: app ? applyAppMode(frontend) : frontend,
      backend: file("app/api/items/route.ts", sample.files.find((x) => x.path === "app/api/items/route.ts")!.content),
      database: sample.files.find((x) => x.path === "prisma/schema.prisma")!.content,
    };
  };
  const run = async (app: boolean, fixer: CallAI) => {
    const runs: GenFile[][] = [];
    const sandbox: Sandbox = { name: "fake", requiresDatabase: false, async verify(input: VerifyInput) { runs.push(input.files); return GOOD; } };
    const events: Record<string, unknown>[] = [];
    const d: VerifyLoopDeps = { sandbox, callAI: fixer, emit: (e) => events.push(e), deadline: Date.now() + 60 * 60_000, log: { log: () => {}, error: () => {} }, sleep: async () => {} };
    const o = await verifyAndRepair({ spec: "x", parts: partsWith(homeBad, app) }, d);
    return { o, runs, events };
  };

  it("App: the phone bug is repaired before any sandbox time; the sandbox then checks the repaired code", async () => {
    const prompts: string[] = [];
    const { o, runs } = await run(true, async (p) => {
      prompts.push(p);
      return file("app/page.tsx", homeFixed);
    });
    expect(o.status).toBe("passed");
    expect(o.rounds[0].steps).toEqual([{ name: "phone", status: "failed" }]);
    expect(prompts[0]).toContain("app-viewport-height");
    expect(runs).toHaveLength(1);
    expect(runs[0].find((x) => x.path === "app/page.tsx")!.content).toContain("min-h-dvh");
  });

  it("a website with the same code is not held up by phone checks", async () => {
    const { o, runs } = await run(false, async () => {
      throw new Error("the AI must not be called");
    });
    expect(o.status).toBe("passed");
    expect(o.rounds[0].steps.map((x) => x.name)).not.toContain("phone");
    expect(runs).toHaveLength(1);
  });

  it(`at most ${APP_REPAIR_ROUNDS} rounds on phone checks; after that the sandbox decides`, async () => {
    const { o, runs } = await run(true, async () => file("app/page.tsx", homeBad)); // the Fixer never repairs it
    expect(o.rounds.slice(0, APP_REPAIR_ROUNDS).every((r) => r.steps[0].name === "phone")).toBe(true);
    expect(runs).toHaveLength(1);
    expect(o.status).toBe("passed");
  });
});

describe("the browser check opens an App build at phone size", () => {
  it("phone window with touch for an app; the desktop window for a website", () => {
    const appFiles = [{ path: "components/AppTabBar.tsx", content: "// Build_Core app tab bar\nexport default function AppTabBar() { return null; }" }];
    expect(isAppBuild(appFiles)).toBe(true);
    expect(isAppBuild([{ path: "components/AppTabBar.tsx", content: "something else" }])).toBe(false);
    expect(contextOptions(true)).toMatchObject({ viewport: PHONE_VIEWPORT, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    expect(PHONE_VIEWPORT).toEqual({ width: 390, height: 844 });
    expect(contextOptions(false)).toMatchObject({ viewport: { width: 1100, height: 760 } });
    expect(contextOptions(false)).not.toHaveProperty("isMobile");
    // the real tab bar carries the marker the sandbox looks for
    const real = applyAppMode(serializeFiles([{ path: "app/page.tsx", content: "export default function P() { return null; }" }, { path: "app/orders/page.tsx", content: "export default function P() { return null; }" }]));
    expect(real).toContain("Build_Core app tab bar");
    const src = read("sandbox/browser.mjs");
    expect(src).toContain("const context = await browser.newContext(contextOptions(phone));");
    expect(src).toMatch(/id: "phone-width"[^\n]*severity: "medium"/);
    // measured against the phone's own width (a phone browser widens innerWidth to fit content that is too wide)
    expect(src).toContain("if (typeof w === \"number\" && w > PHONE_VIEWPORT.width + 2) wide.set(r, w);");
  });
});

describe("the phone menu bar", () => {
  it("a closed menu on a phone shows the menu button, not the profile row", () => {
    const src = read("app/orchestrate/EditorClient.tsx");
    expect(src).toContain('<div className={`px-3 py-2.5 shrink-0 ${sidebarOpen ? "" : "hidden lg:block"}`}>');
  });
});

// A real Chromium (optional: RUNNER_PLAYWRIGHT = a folder with node_modules/playwright-core, e.g. RUNNER_BROWSER_CHANNEL=chrome)
describe.skipIf(!process.env.RUNNER_PLAYWRIGHT)("a real browser at phone size", () => {
  it("flags a screen wider than the phone for an App build, and never checks it for a website", async () => {
    const http = await import("node:http");
    const { runBrowser } = await import("../sandbox/browser.mjs" as string);
    const page = (body: string) => `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body style="margin:0">${body}</body></html>`;
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x").pathname;
      res.setHeader("content-type", "text/html");
      if (u === "/") return res.end(page('<h1>Home</h1><div style="width:600px;height:20px">too wide</div>'));
      if (u === "/orders") return res.end(page("<h1>Orders</h1>"));
      res.statusCode = 404;
      res.end(page("nf"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const pages = [{ path: "app/page.tsx", content: "x" }, { path: "app/orders/page.tsx", content: "x" }];
    const tab = { path: "components/AppTabBar.tsx", content: "// Build_Core app tab bar" };
    try {
      const app = await runBrowser({ base, files: [...pages, tab], budgetMs: 40_000 });
      const phone = app.browser.filter((c: { id: string }) => c.id === "phone-width");
      expect(phone).toEqual([expect.objectContaining({ status: "fail", severity: "medium", route: "/", evidence: "/ is 600px wide on a 390px phone screen" })]);
      const site = await runBrowser({ base, files: pages, budgetMs: 40_000 });
      expect(site.browser.some((c: { id: string }) => c.id === "phone-width")).toBe(false);
    } finally {
      server.close();
    }
  }, 120_000);
});
