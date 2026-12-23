// The Sunrise Bakery build of Dec 23 2026 failed its type check with about 140 errors, nearly all the same mistake: pages used the
// platform's components with the prop names other libraries use (Badge / Alert variant=, PageHeader / EmptyState description=,
// Spinner size=, Button variant="destructive", directionsLink("an address")). The Fixer repaired 25 a round, so 5 rounds were not
// enough. The components now understand those names, the agents are told the exact props, and a type-check output line cut in
// half ("age.tsx" of "app/account/privacy/page.tsx") no longer sends the Fixer to a file that does not exist.
// Real proof (by hand, Next.js 15.5.29 + React 19 + lucide-react): the bakery's usage gave the same 14 TS2322 / TS2559 errors with
// the old components, and 0 errors plus a passing `next build` with these.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AlertCircle, ShoppingBag } from "lucide-react";
import { describe, expect, it } from "vitest";
import Alert from "../blocks/design/components/ui/Alert";
import Badge, { badgeTone } from "../blocks/design/components/ui/Badge";
import Button, { buttonClass } from "../blocks/design/components/ui/Button";
import { PageHeader } from "../blocks/design/components/ui/Layout";
import { EmptyState, Spinner } from "../blocks/design/components/ui/States";
import { directionsLink } from "../blocks/business-info/lib/local-business";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { DESIGN_RULES } from "@/lib/design";
import { parseReportAll } from "@/lib/build/error-parser";
import { tail } from "../sandbox/runner.mjs";
import type { RunnerReport } from "@/lib/build/verify-types";

const html = (el: ReturnType<typeof h>) => renderToStaticMarkup(el);

describe("the ready-made components understand other libraries' prop names", () => {
  it("Badge: variant works like tone, with the usual names mapped; unknown names fall back to neutral", () => {
    expect(html(h(Badge, { variant: "destructive" }, "Cancelled"))).toContain("text-danger");
    expect(html(h(Badge, { variant: "success" }, "Paid"))).toContain("text-success");
    expect(html(h(Badge, { variant: "secondary" }, "Draft"))).toContain("bg-muted");
    expect(html(h(Badge, { tone: "warning" }, "Pending"))).toContain("bg-amber-100");
    expect(badgeTone("Something-else")).toBe("neutral");
    expect(badgeTone(undefined)).toBe("neutral");
    // tone wins over variant
    expect(html(h(Badge, { tone: "success", variant: "destructive" }, "x"))).toContain("text-success");
  });

  it("Alert: variant='destructive' is an error (announced), an icon component or element is shown, description works like children", () => {
    const a = html(h(Alert, { variant: "destructive", icon: AlertCircle }, "Something went wrong"));
    expect(a).toContain('role="alert"');
    expect(a).toContain("<svg");
    expect(a).toContain("Something went wrong");
    expect(html(h(Alert, { variant: "default", description: "Saved" }))).toMatch(/role="status".*Saved/);
    expect(html(h(Alert, { tone: "success", title: "Done", icon: h("span", { id: "i" }) }))).toContain('id="i"');
  });

  it("PageHeader: description works like subtitle and action like actions; back still links back", () => {
    const p = html(h(PageHeader, { title: "About", description: "Fresh bread every day", back: { href: "/", label: "Home" }, action: h("button", null, "New") }));
    expect(p).toContain("Fresh bread every day");
    expect(p).toContain('href="/"');
    expect(p).toContain("<button>New</button>");
  });

  it("EmptyState: description works like text, an icon is shown; Spinner: size and text work", () => {
    const e = html(h(EmptyState, { title: "Empty cart", description: "Add something", icon: ShoppingBag }));
    expect(e).toContain("Add something");
    expect(e).toContain("<svg");
    expect(html(h(Spinner, { size: "lg" }))).toContain("h-8 w-8");
    expect(html(h(Spinner, { text: "Loading orders" }))).toContain("Loading orders");
    expect(html(h(Spinner, {}))).toContain("Loading…");
  });

  it("Button: variant 'destructive' / 'default' and size 'icon' / 'default' map to the design system", () => {
    expect(buttonClass("destructive", "icon")).toBe(buttonClass("danger", "sm"));
    expect(buttonClass("default", "default")).toBe(buttonClass("primary", "md"));
    expect(html(h(Button, { variant: "destructive" }, "Delete"))).toContain("bg-danger");
  });

  it("directionsLink takes an address on its own too", () => {
    expect(directionsLink("12 MG Road, Pune")).toBe("https://www.google.com/maps/dir/?api=1&destination=12%20MG%20Road%2C%20Pune");
    expect(directionsLink(null)).toBe("");
    expect(directionsLink({ lat: "18.5", lng: "73.8" })).toContain("18.500000%2C73.800000");
  });

  it("the files written into generated sites are these (lib/blocks/sources.ts is in sync)", () => {
    expect(BLOCK_SOURCES.design["components/ui/Badge.tsx"]).toContain("destructive");
    expect(BLOCK_SOURCES.design["components/ui/Layout.tsx"]).toContain("description?: ReactNode");
    expect(BLOCK_SOURCES["business-info"]["lib/local-business.ts"]).toContain("typeof where === \"string\"");
  });

  it("the frontend agent is told the exact props", () => {
    const rules = DESIGN_RULES("indigo" as Parameters<typeof DESIGN_RULES>[0]);
    expect(rules).toContain('<Badge tone="neutral|primary|success|danger|warning">');
    expect(rules).toContain("PageHeader takes subtitle and EmptyState takes text (not description)");
  });
});

describe("a type-check output cut in half never invents a file", () => {
  const real = "app/account/privacy/page.tsx(211,5): error TS2322: Type 'string' is not assignable to type 'number'.";
  const report = (output: string): RunnerReport => ({ version: 1, ok: false, degraded: false, durationMs: 0, node: "v22", files: 2, steps: [{ name: "typecheck", status: "failed", ms: 1, output }] }) as unknown as RunnerReport;

  it("the runner keeps the end of a long output from a whole line", () => {
    const long = Array.from({ length: 4000 }, (_, i) => real.replace("211", String(i))).join("\n");
    const kept = tail(long) as string;
    expect(kept.startsWith("...(cut)...\n")).toBe(true);
    expect(kept.split("\n")[1]).toMatch(/^app\/account\/privacy\/page\.tsx\(\d+,5\): error TS2322/);
    expect(tail("short")).toBe("short");
  });

  it("an error in a file the project does not have (a cut line) is dropped; real ones stay", () => {
    const out = `...(cut)...\nage.tsx(211,5): error TS2322: Type 'x' is not assignable.\n${real}`;
    const files = ["app/account/privacy/page.tsx", "app/page.tsx"];
    const errs = parseReportAll(report(out), files);
    expect(errs.map((e) => e.file)).toEqual(["app/account/privacy/page.tsx"]);
    // without the file list (older callers) nothing is dropped
    expect(parseReportAll(report(out), []).map((e) => e.file)).toContain("age.tsx");
    // a real file the platform makes during the check (not in the list, not the end of a listed path) is kept
    expect(parseReportAll(report(".next/types/app/page.ts(3,1): error TS2344: Bad."), files).map((e) => e.file)).toEqual([".next/types/app/page.ts"]);
  });
});
