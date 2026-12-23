// The studio's own look (app/ and components/): Luxe (black and bright gold) by default, and every theme of lib/studio-theme-specs.ts (built in lib/studio-themes.ts). One brand colour ("brand",
// tailwind.config.ts), one grey scale, green (emerald) only for success states, amber only for warnings, and readable text on every solid brand fill. Generated websites have their own themes (lib/design) and are not checked here.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { inr } from "@/lib/plans";
import config from "../tailwind.config";
import { DEFAULT_STUDIO_THEME, STUDIO_THEME_IDS, STUDIO_THEMES, studioThemeCss, themeVars, type StudioPalette } from "@/lib/studio-themes";
import { STUDIO_THEME_SCRIPT } from "@/lib/studio-theme-options";
import { THEME_SPECS } from "@/lib/studio-theme-specs";

const root = path.resolve(__dirname, "..");
const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const uiFiles = [...walk(path.join(root, "app")), ...walk(path.join(root, "components"))].filter((f) => /\.(tsx|ts)$/.test(f));
const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");

// Files where amber means "warning" (alerts, save-this-now boxes, waiting states, severity labels).
const WARNING_FILES = new Set([
  "app/admin/page.tsx",
  "app/admin/costs/page.tsx",
  "app/admin/debug/page.tsx",
  "app/request/page.tsx",
  "app/benchmark/page.tsx",
  "app/tester/TesterClient.tsx",
  "app/orchestrate/EditorClient.tsx",
  "components/FlowView.tsx",
  "components/DeployDialog.tsx",
  "components/Landing.tsx",
  "components/BuildProgress.tsx",
  "components/admin/ui.tsx",
  "components/admin/AdminNav.tsx",
  "components/DomainSearch.tsx",
  "components/VoiceBuilder.tsx",
]);

const luminance = (hex: string) => {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("studio colours", () => {
  it("uses no second brand colour (violet, cyan, indigo, blue, sky, teal, fuchsia, pink, purple, lime)", () => {
    const hits = uiFiles.flatMap((f) =>
      fs
        .readFileSync(f, "utf8")
        .split("\n")
        .flatMap((l, i) => (/\b[a-z:-]*-(violet|purple|indigo|blue|sky|cyan|teal|fuchsia|pink|lime)-\d{2,3}\b/.test(l) ? [`${rel(f)}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  it("uses amber, yellow and orange only for warnings", () => {
    const files = uiFiles.filter((f) => /\b[a-z:-]*-(amber|yellow|orange)-\d{2,3}\b/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(files.filter((f) => !WARNING_FILES.has(f))).toEqual([]);
  });

  it("has an even background: no glowing orbs or dark corners on the home page, no coloured glow shadows", () => {
    const landing = fs.readFileSync(path.join(root, "components/Landing.tsx"), "utf8");
    expect(landing).not.toMatch(/bc-orb-|blur-\[1\d\dpx\]|className="bc-grid/);
    // no dark halos around the big cards of the home page and the pricing page
    for (const f of ["components/Landing.tsx", "app/pricing/page.tsx", "app/orchestrate/editor/PricingModal.tsx"]) {
      expect(fs.readFileSync(path.join(root, f), "utf8"), f).not.toMatch(/\bshadow-(xl|2xl)\b/);
    }
    // the hero as in the chosen sample: Georgia headline (normal weight), italic accent word without a gradient, even background
    expect(landing).toMatch(/<h1 className="[^"]*\bfont-serif\b[^"]*\bfont-normal\b/);
    expect(landing).toContain('className="bc-word italic text-brand-400"');
    expect(landing).toContain("bg-canvas text-white"); // the theme's page colour, even from corner to corner
    expect((config.theme?.extend as { fontFamily?: { serif?: string[] } }).fontFamily?.serif?.[0]).toBe("Georgia");
    const glows = uiFiles.filter((f) => /\bshadow-(brand|emerald|lime)-\d+/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(glows).toEqual([]);
  });

  it("has a full-width header on the home page, while the sections below keep their width", () => {
    const landing = fs.readFileSync(path.join(root, "components/Landing.tsx"), "utf8");
    const inner = /<header\b[^>]*>\s*<div className="([^"]*)"/.exec(landing)?.[1];
    expect(inner, "the header's inner div").toBeDefined();
    const classes = (inner ?? "").split(/\s+/);
    expect(classes).toContain("w-full");
    expect(classes).toContain("lg:px-16");
    expect(inner).not.toContain("max-w-6xl");
    expect(landing).toMatch(/<section className="[^"]*\bmx-auto\b[^"]*\bmax-w-6xl\b/); // the hero keeps its width
  });

  it("uses one grey scale (no neutral, gray or zinc next to slate)", () => {
    const hits = uiFiles.filter((f) => /\b(bg|text|border|from|to|via|ring|divide)-(neutral|gray|zinc)-\d{2,3}\b/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(hits).toEqual([]);
  });

  it("never puts the page text colour on a solid brand fill, and always says the text colour there", () => {
    const hits: string[] = [];
    for (const f of uiFiles) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
        const body = m[2];
        if (!/(^|\s)(bg|from)-brand-(300|400|500)(?![/\d])/.test(body)) continue;
        const white = /(^|\s)text-white(?![/\w-])/.test(body);
        // a button or badge on the fill must say its text colour (it would otherwise inherit the page's white)
        const unset = /\b(px-|py-|flex|inline)/.test(body) && !/(^|\s)text-(black|transparent|[a-z]+-\d{2,3})(?![\w-])/.test(body);
        if (white || unset) hits.push(`${rel(f)}: ${body.slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("writes the text of a white button in the page colour, so it reads in light themes too", () => {
    // "white" is the theme's text colour and "black" its overlay colour, which a light theme sets to the text colour itself:
    // bg-white text-black is then the same colour twice. The page colour (text-canvas) reads on it in every theme.
    const hits: string[] = [];
    for (const f of uiFiles) {
      for (const m of fs.readFileSync(f, "utf8").matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
        const body = m[2];
        if (/(^|\s)bg-white(?![/\w-])/.test(body) && /(^|\s)text-black(?![/\w-])/.test(body)) hits.push(`${rel(f)}: ${body.slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
    for (const id of STUDIO_THEME_IDS) {
      const t = STUDIO_THEMES[id];
      expect(contrast(t.surface.canvas, t.ink), `${id}: page colour on a white button`).toBeGreaterThanOrEqual(7);
    }
  });

  it("gives every gradient button the button's own text colour, on fills that text reads on (brand-300 is for text, not fills)", () => {
    const hits: string[] = [];
    for (const f of uiFiles) {
      for (const m of fs.readFileSync(f, "utf8").matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
        const body = m[2];
        // a solid brand gradient with something on it; thin progress bars (h-full) carry no text
        if (!/\bbg-gradient-to-/.test(body) || !/(^|\s)from-brand-(400|500)(?![/\d])/.test(body) || /\bh-full\b/.test(body)) continue;
        const wrongText = !/(^|\s)text-brand-950(?![\w-])/.test(body);
        const wrongEnd = /(^|\s)(via|to)-brand-\d+/.test(body) && !/(^|\s)(via|to)-brand-(400|500)(?![/\d])/.test(body);
        if (wrongText || wrongEnd) hits.push(`${rel(f)}: ${body.slice(0, 90)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  // A written exception, chosen on purpose: these five themes keep the exact button colours of their spec (lib/studio-theme-specs.ts),
  // whose text is a little under 4.5:1 (4.23 to 4.47). Their main button must still reach 4.2:1, and so must the selected switch of
  // Aubergine and Royal indigo, which uses the same two colours. Every other check stays at 4.5:1.
  const BUTTON_TEXT_EXCEPTIONS = new Set(["sage", "calm-teal", "logo-duo", "aubergine", "royal-indigo"]);
  const SWITCH_TEXT_EXCEPTIONS = new Set(["aubergine", "royal-indigo"]);

  it("is readable in every studio theme and in each sidebar (text, muted text, buttons, badges, switches, success and warning colours)", () => {
    for (const id of STUDIO_THEME_IDS) {
      const theme = STUDIO_THEMES[id];
      const spec = THEME_SPECS.find((s) => s.id === id)!;
      // the exception covers only the spec's own button colours
      if (BUTTON_TEXT_EXCEPTIONS.has(id)) expect([theme.brand["400"], theme.brand["950"]], id).toEqual(spec.button);
      if (SWITCH_TEXT_EXCEPTIONS.has(id)) expect([theme.wine["500"], theme.onWine], id).toEqual(spec.button);
      // a sidebar without a palette of its own but with its own text colour (lib/studio-themes.ts sideInk)
      if (theme.sideInk) {
        expect(contrast(theme.sideInk, theme.surface.side), `${id}: sidebar text`).toBeGreaterThanOrEqual(7);
        expect(contrast(theme.sideInk, theme.surface.hover), `${id}: sidebar text on the hover surface`).toBeGreaterThanOrEqual(7);
      }
      const parts: [string, StudioPalette, boolean][] = [[id, theme, !theme.sidebar]];
      if (theme.sidebar) parts.push([`${id} sidebar`, theme.sidebar, true]);
      for (const [name, t, withSide] of parts) {
        const tw = (n: string, shade: string) => {
          const v = themeVars(t)[`--c-${n}-${shade}`].split(" ").map(Number);
          return "#" + v.map((x) => x.toString(16).padStart(2, "0")).join("");
        };
        const at = (label: string, fg: string, bg: string, min: number) => expect(contrast(fg, bg), `${name}: ${label}`).toBeGreaterThanOrEqual(min);
        // a theme with its own sidebar palette draws the sidebar surface only there
        const surfaces = [...(withSide ? [t.surface.side] : []), t.surface.canvas, t.surface.panel, t.surface.raised];
        for (const bg of surfaces) {
          at("text", t.ink, bg, 7);
          at("muted text (slate-400)", t.slate["400"], bg, 4.5);
          at("accent text (brand-300)", t.brand["300"], bg, 4.5);
        }
        at("text on the hover surface (New chat, tabs)", t.ink, t.surface.hover, 7);
        for (const bg of [t.surface.canvas, t.surface.panel]) {
          at("hints (slate-500)", t.slate["500"], bg, 4.5);
          for (const n of ["emerald", "amber", "red", "rose"]) at(`${n}-300 text`, tw(n, "300"), bg, 4.5);
        }
        at("main button (brand-950 on brand-400)", t.brand["950"], t.brand["400"], BUTTON_TEXT_EXCEPTIONS.has(id) ? 4.2 : 4.5);
        at("main button hover (brand-950 on brand-500)", t.brand["950"], t.brand["500"], 4.5);
        at("agent badges (text on brand-700)", t.ink, t.brand["700"], 4.5);
        at("selected switch (on-wine)", t.onWine, t.wine["500"], SWITCH_TEXT_EXCEPTIONS.has(id) && t === theme ? 4.2 : 4.5);
      }
    }
  });

  it("the default is Luxe exactly as its spec: a near-black studio with white text and bright gold buttons with black text", () => {
    expect(DEFAULT_STUDIO_THEME).toBe("luxe");
    const spec = THEME_SPECS.find((s) => s.id === "luxe")!;
    const t = STUDIO_THEMES.luxe;
    expect([t.surface.side, t.surface.canvas, t.ink, t.slate["400"], t.slate["800"], t.brand["400"], t.brand["950"], t.wine["500"], t.onWine]).toEqual(
      [spec.side[0], spec.canvas, spec.ink, spec.muted, spec.line, spec.button[0], spec.button[1], spec.button[0], spec.button[1]],
    );
    expect([t.surface.side, t.surface.canvas, t.brand["400"], t.brand["950"]]).toEqual(["#050505", "#0e0e0e", "#f0c24b", "#0a0a0a"]);
    // a black sidebar next to a near-black page: one palette, with the sidebar's own white text
    expect(t.sidebar).toBeUndefined();
    expect(t.sideInk).toBe(spec.side[1]);
  });

  it("Wine and white keeps its exact colours: a wine sidebar next to a white workspace, with nothing yellow", () => {
    const t = STUDIO_THEMES.wine;
    const side = t.sidebar!;
    // workspace: white, text #2B1520, muted #6B5560, lines #EFE3E8, wine buttons and switch #7A1F3D with white text
    expect([t.surface.canvas, t.surface.panel, t.ink, t.slate["400"], t.slate["800"], t.brand["400"], t.brand["950"], t.wine["500"], t.onWine]).toEqual(
      ["#ffffff", "#ffffff", "#2b1520", "#6b5560", "#efe3e8", "#7a1f3d", "#ffffff", "#7a1f3d", "#ffffff"],
    );
    // sidebar: #5E1530 with white text, #7A2242 for New chat and the lines around the agent rows
    expect([side.surface.side, side.ink, side.surface.hover, side.slate["800"]]).toEqual(["#5e1530", "#ffffff", "#7a2242", "#7a2242"]);
    expect(t.surface.side).toBe("#5e1530");
    // no rose gold, gold or any other yellow-orange tone (hue 10 to 70 degrees) in the default
    const hue = (c: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      if (d < 0.04) return null; // a grey has no hue
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    for (const p of [t, side]) {
      for (const c of [...Object.values(p.brand), ...Object.values(p.slate), ...Object.values(p.surface), ...Object.values(p.wine), p.ink, p.onWine]) {
        const h = hue(c);
        expect(h === null || h < 10 || h > 70, `${c} looks yellow (hue ${h?.toFixed(0)})`).toBe(true);
      }
    }
    expect(hue("#d9b3a2")).toBeGreaterThan(10); // the old rose gold would fail this check
    // its spec (lib/studio-theme-specs.ts) and these hand-tuned colours agree
    const spec = THEME_SPECS.find((s) => s.id === "wine")!;
    expect([spec.side[0], spec.side[1], spec.canvas, spec.ink, spec.muted, spec.line, spec.button[0], spec.button[1]]).toEqual(
      [side.surface.side, side.ink, t.surface.canvas, t.ink, t.slate["400"], t.slate["800"], t.brand["400"], t.brand["950"]],
    );
  });

  it("comes from the new spec list only: the old theme names are gone and none of the earlier palettes' colours are left", () => {
    expect(STUDIO_THEME_IDS).toEqual(THEME_SPECS.map((s) => s.id));
    for (const old of ["white", "dark"]) expect(STUDIO_THEME_IDS).not.toContain(old); // "White and wine" is white-wine, "Dark wine" dark-wine
    const all = JSON.stringify({ STUDIO_THEMES, THEME_SPECS });
    for (const old of ["#2a1620", "#24121b", "#33202a", "#eadde1", "#d9b3a2", "#f3e6ea", "#3b2431", "#f6efec", "#18213b"]) expect(all).not.toContain(old);
  });

  it("takes every colour from the theme: no hard-coded colours in the studio's pages", () => {
    const hits = uiFiles.flatMap((f) =>
      fs
        .readFileSync(f, "utf8")
        .split("\n")
        .flatMap((l, i) => (/\b(bg|text|border|from|to|via|ring|fill|stroke|divide)-\[#[0-9a-fA-F]{3,8}\]/.test(l) ? [`${rel(f)}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
    const colors = (config.theme?.extend?.colors ?? {}) as Record<string, string | Record<string, string>>;
    for (const name of ["slate", "brand", "emerald", "amber", "red", "rose"]) {
      for (const shade of ["50", "400", "950"]) expect((colors[name] as Record<string, string>)[shade]).toBe(`rgb(var(--c-${name}-${shade}) / <alpha-value>)`);
    }
    for (const name of ["white", "black", "side", "canvas", "panel", "raised", "hover", "onwine"]) expect(colors[name]).toBe(`rgb(var(--c-${name}) / <alpha-value>)`);
    const css = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
    expect(css.match(/#[0-9a-fA-F]{6}\b|rgba?\(\s*\d/g) ?? []).toEqual([]);
  });

  it("lets a person pick the theme, keeps it in this browser and applies it before the page paints", () => {
    const layout = fs.readFileSync(path.join(root, "app/layout.tsx"), "utf8");
    expect(layout).toContain("<style>{THEME_CSS}</style>");
    expect(layout).toContain("dangerouslySetInnerHTML={{ __html: STUDIO_THEME_SCRIPT }}");
    expect(layout).toContain("data-studio-theme={DEFAULT_STUDIO_THEME}");
    const css = studioThemeCss();
    expect(css.startsWith(':root,[data-studio-theme="luxe"]{')).toBe(true);
    expect(css).toContain("--c-canvas:14 14 14"); // Luxe's near-black page
    // every theme on <html>, and on the sidebar in every theme (so switching never leaves old sidebar colours)
    for (const id of STUDIO_THEME_IDS) {
      expect(css).toContain(`[data-studio-theme="${id}"]{`);
      expect(css).toContain(`[data-studio-theme="${id}"] .bc-side{`);
    }
    // the default rule has every variable, the others only what differs from it; they come later, so they win
    expect(css.indexOf(":root,")).toBe(0);
    expect(css).toMatch(/\[data-studio-theme="wine"\]\{[^}]*--c-side:94 21 48/);
    expect(css).toMatch(/\[data-studio-theme="wine"\] \.bc-side\{[^}]*--c-white:255 255 255[^}]*--c-canvas:94 21 48/);
    expect(fs.readFileSync(path.join(root, "app/orchestrate/EditorClient.tsx"), "utf8")).toMatch(/\bbc-side bg-side text-white\b/);
    expect(STUDIO_THEME_SCRIPT).toContain("localStorage.getItem");
    expect(STUDIO_THEME_SCRIPT).toContain(JSON.stringify([...STUDIO_THEME_IDS])); // only known themes are applied
    // the chooser (profile menu) and the light / dark button both save the choice in this browser
    expect(fs.readFileSync(path.join(root, "app/orchestrate/editor/ProfileMenu.tsx"), "utf8")).toMatch(/<ThemeChooser\b/);
    expect(fs.readFileSync(path.join(root, "components/ThemeChooser.tsx"), "utf8")).toContain('role="radiogroup" aria-label="Studio theme"');
    const store = fs.readFileSync(path.join(root, "components/useStudioTheme.ts"), "utf8");
    expect(store).toMatch(/try \{\s*localStorage\.setItem/);
    for (const f of ["components/ThemeChooser.tsx", "components/ThemeToggle.tsx"]) expect(fs.readFileSync(path.join(root, f), "utf8"), f).toContain("applyStudioTheme(");
  });

  it("shows no HTML entities as text on the home page", () => {
    const src = fs.readFileSync(path.join(root, "components/Landing.tsx"), "utf8");
    expect(src.match(/:\s*"[^"\n]*&amp;[^"\n]*"/g) ?? []).toEqual([]); // JSX text may use &amp;, a JS string must not
  });
});

describe("rupee prices", () => {
  it("shows whole rupees without decimals and otherwise always two decimals", () => {
    expect(inr(933030)).toBe("\u20B99,330.30");
    expect(inr(235614)).toBe("\u20B92,356.14");
    expect(inr(28274)).toBe("\u20B9282.74");
    expect(inr(235600)).toBe("\u20B92,356");
  });
});
