// Repairs without AI (lib/build/platform-props.ts): a prop that a platform component does not have is left out of the page.
// Real proof (by hand, Build Core's own quick type check): the Sunrise Bakery draft of Dec 23 2026 with the components as they were
// before that day: 32 type errors, 25 of them settled by this code alone (no AI), 7 left (other kinds, fixed elsewhere).
import { describe, expect, it } from "vitest";
import { declaredProps, stripUnknownPlatformProps } from "@/lib/build/platform-props";
import { requestFix } from "@/lib/build/fixer";
import type { BuildError } from "@/lib/build/verify-types";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";

const UI = (p: string) => ({ path: p, content: BLOCK_SOURCES.design[p] });
const OWNED = new Set(["components/ui/Badge.tsx", "components/ui/Alert.tsx", "components/ui/Layout.tsx", "components/ui/Button.tsx", "components/ui/Modal.tsx"]);
const PAGE = `"use client";
import Badge from "@/components/ui/Badge";
import Alert from "@/components/ui/Alert";
import Button from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Layout";
import Local from "@/components/Local";
export default function P() {
  return (
    <main>
      <Badge pill size="lg" tone="success">Paid</Badge>
      <PageHeader title="About" breadcrumbs={[{ label: "Home" }]} back={{ href: "/", label: "Home" }} />
      <Alert tone="error" icon={X} onDismiss={() => go()}>Oops</Alert>
      <Local weird="x" />
      <Button size="huge" onClick={() => save()}>Save</Button>
    </main>
  );
}
`;
const files = [{ path: "app/about/page.tsx", content: PAGE }, UI("components/ui/Badge.tsx"), UI("components/ui/Alert.tsx"), UI("components/ui/Layout.tsx"), UI("components/ui/Button.tsx"), { path: "components/Local.tsx", content: "export default function Local() { return null; }" }];
const lineOf = (s: string) => PAGE.split("\n").findIndex((l) => l.includes(s)) + 1;
const colOf = (s: string, at: string) => PAGE.split("\n")[lineOf(s) - 1].indexOf(at) + 1;
const err = (s: string, at: string, message: string): BuildError => ({ step: "typecheck", file: "app/about/page.tsx", line: lineOf(s), column: colOf(s, at), code: "TS2322", message, fixable: true });

describe("what the platform components declare", () => {
  it("reads the props type of a default or named export, inline or as a type alias", () => {
    expect([...declaredProps(BLOCK_SOURCES.design["components/ui/Badge.tsx"], "components/ui/Badge.tsx", "default")!]).toEqual(["tone", "variant", "className", "children"]);
    expect(declaredProps(BLOCK_SOURCES.design["components/ui/Layout.tsx"], "components/ui/Layout.tsx", "PageHeader")).toContain("subtitle");
    // Button's props include every HTML button attribute: they cannot be listed, so only what tsc names is left out
    expect(declaredProps(BLOCK_SOURCES.design["components/ui/Button.tsx"], "components/ui/Button.tsx", "default")).toBeNull();
  });
});

describe("unknown props of platform components are left out, nothing else", () => {
  const errors = [
    err("<Badge pill", "pill", "Type '{ children: string; pill: true; size: string; tone: \"success\"; }' is not assignable to type 'IntrinsicAttributes & { ... }'. Property 'pill' does not exist on type 'IntrinsicAttributes & { ... }'."),
    err("<PageHeader", "breadcrumbs", "Type '{ ... }' is not assignable to type 'IntrinsicAttributes & HeaderProps'. Property 'breadcrumbs' does not exist on type 'IntrinsicAttributes & HeaderProps'."),
    err("<Alert", "onDismiss", "Property 'onDismiss' does not exist on type 'IntrinsicAttributes & Props'."),
    err("<Local", "weird", "Property 'weird' does not exist on type 'IntrinsicAttributes'."),
    err("<Button size", "size", "Type '\"huge\"' is not assignable to type 'Variant | undefined'."),
  ];
  const r = stripUnknownPlatformProps(files, errors, OWNED);
  const page = r.changed.get("app/about/page.tsx")!;

  it("every prop the component does not declare goes (pill AND size on Badge), the declared ones stay", () => {
    expect(page).toContain('<Badge tone="success">Paid</Badge>');
    expect(page).toContain('<PageHeader title="About" back={{ href: "/", label: "Home" }} />');
    expect(r.fixes.map((f) => `${f.tag}:${f.props.join(",")}`)).toEqual(expect.arrayContaining(["Badge:pill,size", "PageHeader:breadcrumbs"]));
  });

  it("a wrong text value of a declared prop goes (size=\"huge\"); event handlers never do", () => {
    expect(page).toContain("<Button onClick={() => save()}>Save</Button>");
    // Alert: the error is about onDismiss, an event handler: left for the Fixer (and icon, which Alert declares, stays)
    expect(page).toContain("onDismiss={() => go()}");
    expect([...r.settled].map((e) => e.line)).not.toContain(lineOf("<Alert"));
  });

  it("components that are not the platform's are never touched", () => {
    expect(page).toContain('<Local weird="x" />');
    expect([...r.settled].map((e) => e.line)).not.toContain(lineOf("<Local"));
  });

  it("other errors, and pages that do not parse, are left alone", () => {
    const none = stripUnknownPlatformProps(files, [{ ...errors[0], code: "TS2339" }], OWNED);
    expect(none.changed.size).toBe(0);
    const broken = stripUnknownPlatformProps([{ path: "app/about/page.tsx", content: "<<< not tsx" }, ...files.slice(1)], errors, OWNED);
    expect(broken.changed.size).toBe(0);
  });
});

describe("the Fixer runs it first, and asks the AI only for what is left", () => {
  const parts = { frontend: files.map((f) => `=== FILE: ${f.path} ===\n${f.content}\n`).join("\n"), backend: "", database: "" };
  const only = [err("<Badge pill", "pill", "Property 'pill' does not exist on type 'IntrinsicAttributes & { tone?: string }'.")];

  it("when the code settles every error, the AI is never asked", async () => {
    let asked = 0;
    const r = await requestFix(async () => { asked++; return ""; }, parts, { spec: "", errors: only, files, attempt: 0 }, "Shop", { log: () => {} });
    expect(asked).toBe(0);
    expect(r.applied).toEqual(["app/about/page.tsx"]);
    expect(r.parts.frontend).toContain('<Badge tone="success">Paid</Badge>');
    expect(r.answerChars).toBe(0);
  });

  it("when errors are left, the AI gets only those, with the page as the code left it", async () => {
    const other: BuildError = { step: "typecheck", file: "app/about/page.tsx", line: 1, column: 1, code: "TS2304", message: "Cannot find name 'go'.", fixable: true };
    const prompts: string[] = [];
    const r = await requestFix(async (p) => { prompts.push(p); return ""; }, parts, { spec: "", errors: [...only, other], files, attempt: 0 }, "Shop", { log: () => {} });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Cannot find name 'go'.");
    expect(prompts[0]).not.toContain("Property 'pill'");
    expect(prompts[0]).not.toContain("<Badge pill");
    expect(r.applied).toContain("app/about/page.tsx");
  });
});

describe("all errors of the check, not only the 25 the AI gets", () => {
  it("the code settles errors beyond the AI's list, and the AI's list is refilled with what is left", async () => {
    const parts = { frontend: files.map((f) => `=== FILE: ${f.path} ===\n${f.content}\n`).join("\n"), backend: "", database: "" };
    const pill = err("<Badge pill", "pill", "Property 'pill' does not exist on type 'IntrinsicAttributes & { tone?: string }'.");
    const other: BuildError = { step: "typecheck", file: "app/about/page.tsx", line: 1, column: 1, code: "TS2304", message: "Cannot find name 'go'.", fixable: true };
    const prompts: string[] = [];
    // the AI's list holds only the Badge error; the other error is beyond it
    const r = await requestFix(async (p) => { prompts.push(p); return ""; }, parts, { spec: "", errors: [pill], allErrors: [pill, other], files, attempt: 0 }, "Shop", { log: () => {} });
    expect(r.parts.frontend).toContain('<Badge tone="success">Paid</Badge>');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Cannot find name 'go'.");
  });
});
