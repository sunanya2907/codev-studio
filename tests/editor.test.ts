// Phase 5b: the editor split into app/orchestrate/editor/*. These check what each piece shows and that its buttons call the
// right thing, plus the ZIP export and a full server render of the editor (the page must still render with every piece).
// The pieces without hooks are called as plain functions and their element trees searched: no DOM library needed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import JSZip from "jszip";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/orchestrate" }));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import HistoryList from "@/app/orchestrate/editor/HistoryList";
import AgentPipeline from "@/app/orchestrate/editor/AgentPipeline";
import PricingModal from "@/app/orchestrate/editor/PricingModal";
import ProfileMenu from "@/app/orchestrate/editor/ProfileMenu";
import HostingDialog from "@/app/orchestrate/editor/HostingDialog";
import { buildProjectZip } from "@/app/orchestrate/editor/exportZip";
import { AGENTS, type HistoryItem } from "@/app/orchestrate/editor/agents";
import { PLAN_DETAILS } from "@/lib/plan-details";
import EditorClient from "@/app/orchestrate/EditorClient";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** Expands our own hook-free components (plain functions) so the tree holds only HTML elements and library leaves. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (!isValidElement(node)) return node;
  const el = node as El;
  if (typeof el.type === "function" && /^[A-Z]/.test(el.type.name) && OURS.has(el.type)) return expand((el.type as (p: unknown) => ReactNode)(el.props));
  const children = el.props.children === undefined ? undefined : expand(el.props.children);
  return { ...el, props: { ...el.props, children } } as El;
}
const OURS = new Set<unknown>([HistoryList, AgentPipeline, PricingModal, ProfileMenu]);
const render = (type: (p: never) => ReactNode, props: Record<string, unknown>) => expand(createElement(type as never, props as never));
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
/** The innermost clickable element whose text contains `label`. */
function clickable(node: ReactNode, label: string): El {
  const hits = all(node, (el) => typeof el.props.onClick === "function" && text(el).includes(label));
  if (!hits.length) throw new Error(`nothing clickable with "${label}" in: ${text(node).slice(0, 300)}`);
  return hits[hits.length - 1];
}
const click = (el: El) => (el.props.onClick as () => void)();

const item = (over: Partial<HistoryItem>): HistoryItem => ({
  id: "h1", prompt: "A bakery shop", spec: "", frontend: "", backend: "", database: "", createdAt: "2026-12-01T10:00:00Z", status: "DONE", ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe("HistoryList", () => {
  it("opens a finished build, ignores a running one, explains a failed one", () => {
    const onOpen = vi.fn();
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    const done = item({ id: "a", prompt: "Done shop" });
    const tree = render(HistoryList, {
      items: [done, item({ id: "b", prompt: "Running shop", status: "BUILDING" }), item({ id: "c", prompt: "Broken shop", status: "FAILED", error: "No money" })],
      currentId: "a",
      onOpen,
    });
    click(clickable(tree, "Running shop"));
    expect(onOpen).not.toHaveBeenCalled();
    click(clickable(tree, "Broken shop"));
    expect(alert).toHaveBeenCalledWith("No money");
    expect(onOpen).not.toHaveBeenCalled();
    click(clickable(tree, "Done shop"));
    expect(onOpen).toHaveBeenCalledWith(done);
    expect(text(tree)).toContain("Building…");
    expect(text(tree)).toContain("Failed · token returned");
  });

  it("empty list says how to start", () => {
    expect(text(render(HistoryList, { items: [], currentId: null, onOpen: () => {} }))).toMatch(/No builds yet/);
  });
});

describe("AgentPipeline", () => {
  const props = (over: Record<string, unknown> = {}) => ({
    sidebarOpen: true, open: true, onToggle: vi.fn(), ready: true, tier: "FREE", activeIndex: 0, onSelect: vi.fn(), ...over,
  });

  it("selects the clicked agent and toggles the list", () => {
    const p = props();
    const tree = render(AgentPipeline, p);
    click(clickable(tree, "Backend API"));
    expect(p.onSelect).toHaveBeenCalledWith(2);
    click(clickable(tree, "Multi-Agent Pipeline"));
    expect(p.onToggle).toHaveBeenCalled();
  });

  it("free plan: every agent locked; paid: editable", () => {
    const free = text(render(AgentPipeline, props()));
    expect(free.match(/Locked on Free Plan/g)).toHaveLength(AGENTS.length);
    expect(free).toContain("1/5");
    const pro = text(render(AgentPipeline, props({ tier: "PRO" })));
    expect(pro).not.toContain("Locked on Free Plan");
    expect(pro).toContain("5/5");
  });

  it("waits for the remembered setting, and shows icons only in a narrow sidebar", () => {
    expect(text(render(AgentPipeline, props({ ready: false })))).not.toContain("Agent 1");
    expect(text(render(AgentPipeline, props({ open: false })))).not.toContain("Agent 1");
    const narrow = render(AgentPipeline, props({ sidebarOpen: false, open: false }));
    expect(all(narrow, (el) => el.type === "button")).toHaveLength(AGENTS.length);
    expect(text(narrow)).not.toContain("Agent 1");
  });
});

describe("PricingModal", () => {
  const props = (over: Record<string, unknown> = {}) => ({
    tier: "FREE", provider: "razorpay", onProvider: vi.fn(), billingLoading: null, extraTokensCount: 5, onExtraTokensCount: vi.fn(),
    onSelectPlan: vi.fn(), onBuyTokens: vi.fn(), onManage: vi.fn(), onClose: vi.fn(), ...over,
  });

  it("every plan is listed; choosing one starts that checkout", () => {
    const p = props();
    const tree = render(PricingModal, p);
    for (const plan of PLAN_DETAILS) expect(text(tree)).toContain(plan.name);
    const pro = PLAN_DETAILS.find((x) => x.id === "PRO")!;
    click(clickable(tree, `Select ${pro.name}`));
    expect(p.onSelectPlan).toHaveBeenCalledWith("PRO");
  });

  it("the current plan cannot be bought again; paid plans can manage the subscription", () => {
    const free = render(PricingModal, props());
    expect(text(free)).not.toContain("Manage subscription");
    const p = props({ tier: "PRO" });
    const tree = render(PricingModal, p);
    expect(clickable(tree, "Active Plan").props.disabled).toBe(true);
    click(clickable(tree, "Manage subscription"));
    expect(p.onManage).toHaveBeenCalled();
  });

  it("extra tokens: buys the chosen count, never fewer than 1", () => {
    const p = props({ extraTokensCount: 7 });
    const tree = render(PricingModal, p);
    click(clickable(tree, "Buy for"));
    expect(p.onBuyTokens).toHaveBeenCalledWith(7);
    const input = all(tree, (el) => el.type === "input")[0];
    (input.props.onChange as (e: unknown) => void)({ target: { value: "-3" } });
    expect(p.onExtraTokensCount).toHaveBeenCalledWith(1);
  });

  it("shows which checkout is opening", () => {
    expect(text(render(PricingModal, props({ billingLoading: "TOPUP" })))).toContain("Adding...");
    expect(text(render(PricingModal, props({ billingLoading: "STANDARD" })))).toContain("Activating...");
  });
});

describe("ProfileMenu", () => {
  const props = (over: Record<string, unknown> = {}) => ({
    pos: { left: 10, bottom: 20 }, label: "asha@example.com", tier: "FREE", tokenBalance: 3, maxTokens: 5, isAdmin: false,
    onClose: vi.fn(), onProfile: vi.fn(), onPricing: vi.fn(), ...over,
  });

  it("shows plan and tokens, opens profile and pricing", () => {
    const p = props();
    const tree = render(ProfileMenu, p);
    expect(text(tree)).toContain("Free Plan · 3 / 5 tokens left");
    // the Theme item (it reads the theme with a hook, so it stays a component here and is not called)
    expect(all(tree, (el) => typeof el.type === "function" && el.type.name === "ThemeItem")).toHaveLength(1);
    click(clickable(tree, "Profile settings"));
    expect(p.onProfile).toHaveBeenCalled();
    click(clickable(tree, "Upgrade plan"));
    expect(p.onPricing).toHaveBeenCalled();
  });

  it("admin dashboard only for admins; paid plans see 'Buy extra tokens'", () => {
    expect(text(render(ProfileMenu, props()))).not.toContain("Admin dashboard");
    const admin = text(render(ProfileMenu, props({ isAdmin: true, tier: "PRO" })));
    expect(admin).toContain("Admin dashboard");
    expect(admin).toContain("Buy extra tokens");
  });

  it("log out signs out to the home page", async () => {
    const { signOut } = await import("next-auth/react");
    click(clickable(render(ProfileMenu, props()), "Log out"));
    expect(signOut).toHaveBeenCalledWith({ callbackUrl: "/" });
  });
});

describe("HostingDialog", () => {
  it("deploy only with an open build; GitHub always", () => {
    const html = (canDeploy: boolean) => renderToString(createElement(HostingDialog, { canDeploy, onClose() {}, onDeploy() {}, onGithub() {} }));
    expect(html(true)).toContain("Deploy live");
    expect(html(false)).not.toContain("Deploy live");
    expect(html(false)).toContain("Push to GitHub");
  });
});

describe("Export ZIP", () => {
  const buffers = {
    spec: "# Bakery\nA small shop.",
    frontend: "=== FILE: app/page.tsx ===\nexport default function Home() { return <main>Hi</main>; }",
    backend: "",
    database: 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n\nmodel Item {\n  id String @id @default(cuid())\n  name String\n}\n',
    qa: "",
    flow: "",
  };
  const unzip = async (blob: Blob) => JSZip.loadAsync(await blob.arrayBuffer());

  it("holds the project and the trial .env for this build", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ env: "GATEWAY_TOKEN=x\n", expiresAt: "2026-12-30T00:00:00Z" })));
    const { blob, trialNote } = await buildProjectZip(buffers, "postgresql", "h1", f as unknown as typeof fetch);
    const zip = await unzip(blob);
    expect(Object.keys(zip.files)).toEqual(expect.arrayContaining(["package.json", "app/page.tsx", "prisma/schema.prisma", ".env"]));
    expect(await zip.file(".env")!.async("string")).toBe("GATEWAY_TOKEN=x\n");
    expect(trialNote).toContain("valid until 2026-12-30");
    expect(f).toHaveBeenCalledWith("/api/gateway/issue", expect.objectContaining({ method: "POST", body: JSON.stringify({ historyId: "h1" }) }));
  });

  it("still downloads when trial keys cannot be made; no request without a build", async () => {
    const failing = vi.fn(async () => new Response("{}", { status: 429 }));
    const r = await buildProjectZip(buffers, "postgresql", "h1", failing as unknown as typeof fetch);
    expect((await unzip(r.blob)).file(".env")).toBeNull();
    expect(r.trialNote).toMatch(/could not be created/);
    const none = vi.fn();
    const r2 = await buildProjectZip(buffers, "postgresql", null, none as unknown as typeof fetch);
    expect(none).not.toHaveBeenCalled();
    expect(r2.trialNote).toBe("");
  });

  it("converts the schema for the chosen database", async () => {
    const { blob } = await buildProjectZip(buffers, "mysql", null);
    expect(await (await unzip(blob)).file("prisma/schema.prisma")!.async("string")).toContain('provider = "mysql"');
  });
});

describe("the whole editor still renders", () => {
  it("server render with every piece in place", () => {
    const html = renderToString(createElement(EditorClient, { userName: "Asha", userEmail: "asha@example.com", userImage: null, isAdmin: false }));
    for (const s of ["Build_Core", "New Chat", "Multi-Agent Pipeline", "Describe the Website Idea", "Agent 1", "Make your website online"]) expect(html).toContain(s);
  });
});

describe("Phase 5b clean-up stays done", () => {
  it("no hidden-code build step and no second copy of the Stripe routes", async () => {
    const { existsSync, readFileSync } = await import("node:fs");
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("javascript-obfuscator");
    expect(Object.values(pkg.scripts as Record<string, string>).join(" ")).not.toMatch(/obfuscat/);
    expect(existsSync("scripts/obfuscate-build.mjs")).toBe(false);
    expect(existsSync("stripe")).toBe(false); // the real routes are app/api/stripe/*
  });

  it("the editor does not grow back into one huge file", async () => {
    const { readFileSync } = await import("node:fs");
    // was 2316 lines; new parts go in app/orchestrate/editor/
    expect(readFileSync("app/orchestrate/EditorClient.tsx", "utf8").split("\n").length).toBeLessThan(1600);
  });
});
