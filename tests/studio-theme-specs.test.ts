// The studio's colour themes come from a short spec list (lib/studio-theme-specs.ts): Luxe (black and bright gold) is the default,
// every theme is offered in the theme chooser (profile menu), and the light / dark button switches a theme to its pair.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DEFAULT_THEME_ID, THEME_SPECS } from "@/lib/studio-theme-specs";
import { makeTheme, STUDIO_THEMES } from "@/lib/studio-themes";
import { DEFAULT_STUDIO_THEME, oppositeModeTheme, STUDIO_THEME_IDS, STUDIO_THEME_KEY, STUDIO_THEME_SCRIPT } from "@/lib/studio-theme-options";

const root = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const byId = new Map(THEME_SPECS.map((s) => [s.id, s]));

/** Runs the <head> script with a saved value and returns the theme it put on <html>, or null when it put none. */
function headScript(saved: string | null): string | null {
  let set: string | null = null;
  const document = { documentElement: { setAttribute: (name: string, value: string) => void (name === "data-studio-theme" && (set = value)) } };
  const localStorage = { getItem: (key: string) => (key === STUDIO_THEME_KEY ? saved : null) };
  vm.runInNewContext(STUDIO_THEME_SCRIPT, { document, localStorage });
  return set;
}

describe("studio theme specs (lib/studio-theme-specs.ts)", () => {
  it("has 44 themes with unique ids and 6-digit hex colours, Luxe first and the default, and every one builds", () => {
    expect(THEME_SPECS).toHaveLength(44);
    expect(new Set(THEME_SPECS.map((s) => s.id)).size).toBe(44);
    expect(DEFAULT_THEME_ID).toBe("luxe");
    expect(DEFAULT_STUDIO_THEME).toBe("luxe");
    expect(THEME_SPECS[0].id).toBe("luxe");
    expect([...STUDIO_THEME_IDS]).toEqual(THEME_SPECS.map((s) => s.id));
    for (const s of THEME_SPECS) {
      for (const c of [...s.side, s.canvas, s.ink, s.muted, s.line, ...s.button, ...(s.select ?? [])]) expect(c, `${s.id}: ${c}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(() => makeTheme(s), s.id).not.toThrow();
      expect(STUDIO_THEMES[s.id]?.label, s.id).toBe(s.label);
    }
  });

  it("pairs a theme only with an existing theme of the other mode, and the pair points back", () => {
    for (const s of THEME_SPECS) {
      if (!s.pair) continue;
      const p = byId.get(s.pair);
      expect(p, `${s.id} -> ${s.pair}`).toBeDefined();
      expect(p?.mode, `${s.id} -> ${s.pair}`).not.toBe(s.mode);
      expect(p?.pair, `${s.pair} points back to ${s.id}`).toBe(s.id);
    }
  });

  it("the light / dark button goes to the pair, or else from a dark theme to Luxe light and from a light theme to Luxe", () => {
    expect(oppositeModeTheme("luxe")).toBe("luxe-light");
    expect(oppositeModeTheme("luxe-light")).toBe("luxe");
    expect(oppositeModeTheme("wine")).toBe("soft-wine");
    expect(oppositeModeTheme("graphite")).toBe("luxe-light"); // dark, no pair
    expect(oppositeModeTheme("navy-light")).toBe("dusk-blue");
    expect(oppositeModeTheme("sage")).toBe("forest-light");
    for (const s of THEME_SPECS) expect(byId.get(oppositeModeTheme(s.id))?.mode, s.id).not.toBe(s.mode);
  });

  it("the script in <head> applies only known themes, so an old saved id falls back to Luxe", () => {
    expect(headScript("sage")).toBe("sage");
    expect(headScript("luxe-light")).toBe("luxe-light");
    for (const old of ["white", "dark", "", "nope", null]) expect(headScript(old), String(old)).toBeNull();
  });

  it("offers every theme in the profile menu's chooser and the light / dark button on the home page and in the editor", () => {
    const menu = read("app/orchestrate/editor/ProfileMenu.tsx");
    expect(menu).toMatch(/<ThemeChooser\b/);
    expect(menu).toMatch(/\bPalette\b/);
    const chooser = read("components/ThemeChooser.tsx");
    expect(chooser).toContain('role="radiogroup" aria-label="Studio theme"');
    expect(chooser).toContain('role="radio"');
    expect(chooser).toContain("aria-checked");
    const landing = read("components/Landing.tsx");
    expect(landing).not.toContain("StudioThemePicker"); // the theme lives in the profile now
    // light / dark too: only in the profile menu, under Theme; no top bar has the button any more
    expect(landing).not.toContain("ThemeToggle");
    expect(read("app/orchestrate/EditorClient.tsx")).not.toContain("ThemeToggle");
    expect(menu).toMatch(/<ThemeItem \/>\s*\{\/\*[^*]*\*\/\}\s*<ThemeToggle \/>/);
    const toggle = read("components/ThemeToggle.tsx");
    expect(toggle).toContain('role="menuitemcheckbox"');
    expect(toggle).toContain("aria-checked={dark}");
    expect(toggle).toContain("Switch to light mode");
    expect(toggle).toContain("Switch to dark mode");
  });

  it("uses the new hover fill everywhere and no hard-coded colours in the light / dark button or the chooser", () => {
    const walk = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const ui = [...walk(path.join(root, "app")), ...walk(path.join(root, "components"))].filter((f) => /\.tsx?$/.test(f));
    expect(ui.filter((f) => fs.readFileSync(f, "utf8").includes("hover:bg-brand-300")).map((f) => path.relative(root, f))).toEqual([]);
    for (const f of ["components/ThemeToggle.tsx", "components/ThemeChooser.tsx"]) expect(read(f), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });

  it("keeps every sidebar's own text colour readable on it", () => {
    for (const s of THEME_SPECS) {
      const t = STUDIO_THEMES[s.id];
      expect(t.surface.side, s.id).toBe(s.side[0]);
      expect((t.sidebar ?? t).ink === s.side[1] || t.sideInk === s.side[1], `${s.id}: sidebar text ${s.side[1]}`).toBe(true);
    }
  });
});
