// The Sunrise Bakery draft of Dec 23 2026: after the component names, 5 type errors were left in two places, and its Live Preview
// crashed. Real proof (by hand, Build Core's own quick type check on that exact draft): 32 errors before, 0 after, and its
// `next build` on Next.js 15.5.29 passes; its preview opened in Chrome crashed with "process is not defined" before and renders after.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Field, { Input } from "../blocks/design/components/ui/Field";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { indiaFiles } from "@/lib/india-pack";
import { buildPreviewHtml, PROCESS_SHIM } from "@/lib/preview";

const html = (el: ReturnType<typeof h>) => renderToStaticMarkup(el);
const idOfLabel = (s: string) => /<label for="([^"]+)"/.exec(s)?.[1];

describe("Field: a help line under the input, or a wrapper around it", () => {
  it("one input: as before, the label points to it", () => {
    const s = html(h(Field, { label: "Name", error: "Required" }, h(Input, { value: "", readOnly: true })));
    expect(s).toMatch(new RegExp(`<input[^>]*id="${idOfLabel(s)}"`));
    expect(s).toContain('aria-invalid="true"');
  });

  it("an input and a help line (the bakery's profile page): the label points to the input, the line is shown", () => {
    const s = html(h(Field, { label: "Email" }, h(Input, { type: "email", value: "a@b.co", readOnly: true }), h("p", null, "Your login email cannot be changed here.")));
    expect(s).toMatch(new RegExp(`<input[^>]*id="${idOfLabel(s)}"`));
    expect(s).toContain("Your login email cannot be changed here.");
  });

  it("an input inside a wrapper with a show-password button: the INPUT gets the label, not the wrapper", () => {
    const s = html(h(Field, { label: "Password", hint: "10 characters or more", required: true }, h("div", { className: "relative" }, h(Input, { type: "password", value: "", readOnly: true }), h("button", { type: "button" }, "Show"))));
    const id = idOfLabel(s)!;
    expect(s).toMatch(new RegExp(`<input[^>]*id="${id.replace(/[:]/g, "\\:")}"`));
    expect(s).toMatch(/<input[^>]*required=""/);
    expect(s).toMatch(/<input[^>]*aria-describedby="[^"]*-hint"/);
    expect(s).not.toMatch(new RegExp(`<div class="relative" id=`));
  });

  it("an input with its own id keeps it, and a custom control still gets the id", () => {
    expect(idOfLabel(html(h(Field, { label: "Pin" }, h(Input, { id: "pin", value: "", readOnly: true }))))).toBe("pin");
    const custom = () => h("span", { "data-custom": true });
    const s = html(h(Field, { label: "Date" }, h(custom)));
    expect(s).toContain("<span data-custom=\"true\"></span>");
  });

  it("generated sites get this Field", () => {
    expect(BLOCK_SOURCES.design["components/ui/Field.tsx"]).toContain("children?: ReactNode");
  });
});

describe("dpdpConsent: the purpose's words work too, and text is the record", () => {
  it("in the file generated sites get", () => {
    const src = indiaFiles("frontend").find((f) => f.path === "app/privacy/dpdp.ts")!.content;
    expect(src).toContain("which: DpdpPurpose | string");
    expect(src).toContain("return { label, details, record, text: record };");
  });

  it("runs: by words it finds the same purpose as by object, and text equals record", async () => {
    const ts = await import("typescript");
    const load = (path: string, deps: Record<string, unknown> = {}) => {
      const src = indiaFiles("frontend").find((f) => f.path === path)!.content;
      const js = ts.transpileModule(src.replace(/^import[^\n]*\n/gm, ""), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
      const mod: Record<string, unknown> = {};
      new Function("exports", ...Object.keys(deps), js)(mod, ...Object.values(deps));
      return mod;
    };
    const india = load("lib/india.ts");
    const mod = load("app/privacy/dpdp.ts", india);
    type Fn = (...a: unknown[]) => Record<string, string>;
    const info = (mod.dpdpInfo as Fn)({ "site.name": "Sunrise Bakery" }, { purposes: [{ purpose: "fulfill bakery orders and pickups", data: ["name", "phone", "address"] }], updated: "2026-12-20" });
    const byWords = (mod.dpdpConsent as Fn)(info, "fulfill bakery orders and pickups");
    const byObject = (mod.dpdpConsent as Fn)(info, (info as unknown as { purposes: unknown[] }).purposes[0]);
    expect(byWords).toEqual(byObject);
    expect(byWords.text).toBe(byWords.record);
    expect(byWords.label).toContain("name, phone and address");
  });
});

describe("Live Preview: pages that read process.env no longer crash", () => {
  it("the preview defines process.env before the site's code runs", () => {
    const page = buildPreviewHtml('=== FILE: app/page.tsx ===\n"use client";\nexport default function H() { return <a href={process.env.NEXT_PUBLIC_APP_URL}>x</a>; }\n');
    expect(page).toContain(PROCESS_SHIM);
    expect(page.indexOf(PROCESS_SHIM)).toBeLessThan(page.indexOf("__PREVIEW_FILES__"));
    const win: { process?: { env: Record<string, string> } } = {};
    new Function("window", PROCESS_SHIM)(win);
    expect(win.process!.env.NODE_ENV).toBe("production");
    const own = { process: { env: { A: "1" } } };
    new Function("window", PROCESS_SHIM)(own);
    expect(own.process.env.A).toBe("1"); // never replaces a real one
  });
});
