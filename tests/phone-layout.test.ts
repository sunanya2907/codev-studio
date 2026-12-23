// The studio on a phone (390 px wide): one top bar, nothing scattered. Checked with real phone screenshots (Chrome at 390 x 844,
// touch); these tests keep the layout rules in place.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

describe("the builder on a phone", () => {
  const editor = read("app/orchestrate/EditorClient.tsx");

  it("one top bar: menu, Build_Core and the theme button; the screens' own bars hide theirs on phones", () => {
    expect(editor).toContain('<div className={`${sidebarOpen ? "flex" : "flex lg:hidden"} items-center gap-1.5`}>');
    expect(editor).toMatch(/<div className="lg:hidden">\s*<ThemeToggle \/>\s*<\/div>/);
    expect(editor).toContain('<header className="hidden lg:flex h-16'); // the first screen's extra bar
    expect(editor.match(/<span className="hidden lg:inline-flex">\s*<ThemeToggle \/>/g)).toHaveLength(2); // building and result bars
  });

  it("the result screen: the two tabs share the width, the actions sit in one row that never wraps", () => {
    expect(editor.match(/flex-1 sm:flex-none justify-center flex items-center gap-2 px-4 py-2 sm:py-1\.5/g)).toHaveLength(2);
    expect(editor).toContain("overflow-x-auto [&>*]:shrink-0 [&>*]:whitespace-nowrap");
    expect(editor).toContain('<span className="hidden sm:inline">Copy Buffer</span>');
    expect(editor).toContain('aria-label="Copy the code"');
    expect(editor).toContain('<div className="hidden sm:flex items-center gap-3 shrink-0">'); // Back / Next: the tabs do it on phones
    expect(editor).toContain("order-first sm:order-none w-full sm:w-auto sm:flex-1"); // the instruction box gets its own row
  });

  it("the chat box and the planning chat: switch across the width, buttons full width, Build the widest", () => {
    const composer = read("app/orchestrate/editor/IdeaComposer.tsx");
    expect(composer).toContain('className="w-full sm:w-auto grid grid-cols-2 sm:flex gap-1');
    expect(composer).toContain('className="flex-1 sm:flex-none justify-center h-10');
    const chat = read("app/orchestrate/editor/PlanningChat.tsx");
    expect(chat).toContain("sticky bottom-0 mt-6 flex flex-col sm:flex-row");
    expect(chat).toContain('<span className="order-last flex justify-center sm:order-none sm:mr-auto">{notify}</span>');
  });
});

describe("the home page on a phone", () => {
  const landing = read("components/Landing.tsx");
  it("Sign in in the top bar on phones too; less empty space between sections; a footer that wraps", () => {
    expect(landing).toMatch(/<a href="#start" className="rounded-full border[^"]*">Sign in<\/a>/);
    expect(landing).not.toMatch(/className="hidden rounded-full[^"]*md:block">Sign in/);
    for (const id of ["agents", "how", "pricing"]) expect(landing).toContain(`<section id="${id}" className="scroll-mt-20 relative z-10 mx-auto max-w-6xl px-6 py-12 sm:py-20">`);
    expect(landing).toContain('<nav aria-label="Legal and pricing" className="mt-3 flex flex-wrap items-center justify-center gap-x-6 gap-y-2">');
  });
});
