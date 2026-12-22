// The studio's own colours (not the generated websites: those have lib/design). Every colour of the studio comes from CSS
// variables set here, so a user can switch the whole studio with one attribute on <html> (data-studio-theme). Each theme is a
// short spec in lib/studio-theme-specs.ts (sidebar, page, text, muted text, lines, button, switch); makeTheme() builds the full
// palette from it. "Luxe" (black and bright gold) is the default.
//
// Tailwind (tailwind.config.ts) maps its colour names to these variables: slate (the greys), brand (the main accent), wine (the
// selected switch), white (the text colour, "ink"), black (the overlay colour), the semantic emerald / amber / red / rose, and the
// surfaces side, canvas, panel, raised and hover. A light palette turns the ramps round (950 is the lightest), so the same class
// names work everywhere. A theme whose sidebar is dark on a light page (or light on a dark page) gives the editor's sidebar (class
// "bc-side") a palette of its own: the variables are set again on that element, so everything inside it (menus too) takes the
// sidebar's colours. Pure data and string building: used by the root layout (server) and by the tests.
import twColors from "tailwindcss/colors";
import { DEFAULT_STUDIO_THEME, STUDIO_THEME_IDS, type StudioThemeId } from "@/lib/studio-theme-options";
import { THEME_SPECS, type ThemeSpec } from "@/lib/studio-theme-specs";

export { DEFAULT_STUDIO_THEME, STUDIO_THEME_IDS, type StudioThemeId };

type Ramp = Record<"50" | "100" | "200" | "300" | "400" | "500" | "600" | "700" | "800" | "900" | "950", string>;
export const SHADES = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"] as const;

export type StudioPalette = {
  dark: boolean;
  slate: Ramp;
  brand: Ramp;
  wine: { 400: string; 500: string; 900: string };
  /** text colour (Tailwind "white") */
  ink: string;
  /** text on wine-500 (selected switches) */
  onWine: string;
  /** overlay colour (Tailwind "black") */
  shade: string;
  surface: { side: string; canvas: string; panel: string; raised: string; hover: string };
};
export type StudioTheme = StudioPalette & {
  id: StudioThemeId;
  label: string;
  group: ThemeSpec["group"];
  /** the editor sidebar's own palette, when the sidebar is dark on a light page or light on a dark page */
  sidebar?: StudioPalette;
  /** the sidebar's own text colour, when it has no palette of its own and its text differs from the page text */
  sideInk?: string;
};

const reverse = (r: Ramp): Ramp => Object.fromEntries(SHADES.map((s, i) => [s, r[SHADES[SHADES.length - 1 - i]]])) as Ramp;
const tw = (name: "emerald" | "amber" | "red" | "rose"): Ramp => {
  const p = (twColors as unknown as Record<string, Record<string, string>>)[name];
  return Object.fromEntries(SHADES.map((s) => [s, p[s]])) as Ramp;
};

// ---- colour arithmetic (sRGB hex; contrast as in WCAG 2) ----
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c: number[]) => "#" + c.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, "0")).join("");
/** a + (b - a) * t, per channel */
const mix = (a: string, b: string, t: number) => {
  const [x, y] = [channels(a), channels(b)];
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((v) => v / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** Dark enough that light text reads better on it than dark text (the contrast midpoint between black and white). */
const isDark = (hex: string) => luminance(hex) < 0.179;
/** The first colour from `from` toward `to` (1% steps) that passes `ok`; `to` itself when none does. */
const reach = (from: string, to: string, ok: (c: string) => boolean) => {
  for (let i = 0; i <= 100; i++) {
    const c = mix(from, to, i / 100);
    if (ok(c)) return c;
  }
  return to;
};
/** `from` moved toward `to` by `t` at most, and less when needed so that `ok` still holds (`from` itself at worst). */
const upTo = (from: string, to: string, t: number, ok: (c: string) => boolean) => {
  for (let i = Math.round(t * 200); i > 0; i--) {
    const c = mix(from, to, i / 200);
    if (ok(c)) return c;
  }
  return from;
};

// Reading levels the palettes are built to (a little above the tests' minimums, 7 for text and 4.5 for the rest).
const TEXT = 7.05;
const READ = 4.6;

type PaletteSpec = {
  dark: boolean;
  canvas: string;
  ink: string;
  muted: string;
  line: string;
  button: readonly [string, string];
  select: readonly [string, string];
  /** where this palette draws its sidebar: the same element as the page when the sidebar has no palette of its own */
  side: string;
  /** more surfaces this palette's accent text is read on (the sidebar, when it uses the page's palette) */
  alsoReadOn?: string[];
};

/** The hover fill of a button: a little away from its text colour when the fill has room for that (the text gets clearer),
 *  otherwise a little toward it, as long as the text still reads. */
function hoverFill(bg: string, text: string) {
  const away = mix(bg, luminance(text) > luminance(bg) ? "#000000" : "#ffffff", 0.12);
  if (contrast(away, bg) >= 1.08) return away;
  return upTo(bg, text, 0.1, (c) => contrast(text, c) >= READ);
}

/** One full palette (greys, accent, switch, surfaces) from a few colours. Rules: lib/studio-theme-specs.ts and README.md. */
function makePalette(p: PaletteSpec): StudioPalette {
  const { dark, canvas, ink, muted, line } = p;
  const [buttonBg, buttonText] = p.button;
  // cards and raised boxes: the page a touch toward the text colour, never so far that the text or the muted text gets harder to read
  const reads = (c: string) => contrast(ink, c) >= TEXT && contrast(muted, c) >= READ;
  const panel = upTo(canvas, ink, dark ? 0.035 : 0.012, reads);
  const raised = upTo(canvas, ink, dark ? 0.065 : 0.03, reads);
  const hover = upTo(canvas, ink, dark ? 0.11 : 0.06, (c) => contrast(ink, c) >= TEXT);
  const textSurfaces = [canvas, panel, raised, ...(p.alsoReadOn ?? [])];
  const readsOnAll = (c: string) => textSurfaces.every((s) => contrast(c, s) >= READ);

  const slate: Ramp = {
    50: ink,
    100: mix(ink, muted, 0.18),
    200: mix(ink, muted, 0.38),
    300: mix(ink, muted, 0.62),
    400: muted,
    // hints: the muted text a little toward the page, while it still reads on the page and on cards
    500: upTo(muted, canvas, 0.25, (c) => contrast(c, canvas) >= READ && contrast(c, panel) >= READ),
    600: mix(muted, line, 0.5),
    700: mix(line, muted, 0.22),
    800: line,
    900: panel,
    950: mix(canvas, dark ? "#000000" : "#ffffff", 0.3),
  };

  // accent text: the button colour pushed toward the text colour until it reads on every surface
  const accent = reach(buttonBg, ink, readsOnAll);
  const brand: Ramp = {
    50: mix(accent, ink, 0.75),
    100: mix(accent, ink, 0.5),
    200: reach(mix(accent, ink, 0.25), ink, readsOnAll),
    300: accent,
    400: buttonBg,
    500: hoverFill(buttonBg, buttonText),
    // tiles and badges with text on them: the button colour toward the page until the text reads on it
    600: reach(mix(buttonBg, canvas, 0.35), canvas, (c) => contrast(ink, c) >= READ),
    700: reach(mix(buttonBg, canvas, 0.55), canvas, (c) => contrast(ink, c) >= 5.2),
    // soft tints
    800: mix(canvas, buttonBg, 0.18),
    900: mix(canvas, buttonBg, 0.09),
    950: buttonText,
  };

  const [selectBg, selectText] = p.select;
  return {
    dark,
    slate,
    brand,
    wine: { 400: mix(selectBg, canvas, 0.12), 500: selectBg, 900: mix(canvas, selectBg, 0.15) },
    ink,
    onWine: selectText,
    shade: dark ? mix(canvas, "#000000", 0.6) : ink,
    surface: { side: p.side, canvas, panel, raised, hover },
  };
}

/** The sidebar's own palette, from its two colours: muted text and lines from its text toward its background; the page's button
 *  when it stands out on the sidebar, otherwise the same button with its two colours swapped (gold on black instead of black on black). */
function makeSidebar(spec: ThemeSpec): StudioPalette {
  const [bg, text] = spec.side;
  const muted = upTo(text, bg, 0.6, (c) => contrast(c, bg) >= 5.3);
  const button: readonly [string, string] = contrast(spec.button[0], bg) >= 1.6 ? spec.button : [spec.button[1], spec.button[0]];
  // the Website / App switch is not in the sidebar; inside it, the switch colours are the button's when they read well
  const select: readonly [string, string] = contrast(button[0], button[1]) >= 4.5 ? button : [text, bg];
  return makePalette({ dark: isDark(bg), canvas: bg, ink: text, muted, line: mix(bg, text, 0.14), button, select, side: bg });
}

// "Wine and white" keeps the palettes it was tuned with by hand (a deep wine sidebar next to a white workspace with wine buttons):
// makeTheme returns them for its spec, and the tests check that the spec and these colours agree.
const WINE_WORKSPACE: StudioPalette = {
  dark: false,
  slate: { 50: "#2b1520", 100: "#361f2b", 200: "#3f2833", 300: "#4f3541", 400: "#6b5560", 500: "#76606b", 600: "#a8949e", 700: "#dccad2", 800: "#efe3e8", 900: "#ffffff", 950: "#fdfbfc" },
  brand: { 50: "#3a0f20", 100: "#4a1428", 200: "#5a1830", 300: "#651832", 400: "#7a1f3d", 500: "#6a1a35", 600: "#e3c3d0", 700: "#f0d9e2", 800: "#f3e3ea", 900: "#f8eef2", 950: "#ffffff" },
  wine: { 400: "#8e2a4c", 500: "#7a1f3d", 900: "#f3e3ea" },
  ink: "#2b1520",
  onWine: "#ffffff",
  shade: "#2b1520",
  surface: { side: "#5e1530", canvas: "#ffffff", panel: "#ffffff", raised: "#fcf9fa", hover: "#f3e3ea" },
};
const WINE_SIDEBAR: StudioPalette = {
  dark: true,
  slate: { 50: "#ffffff", 100: "#fff7fa", 200: "#fbeef3", 300: "#f3dce5", 400: "#ebcfd9", 500: "#dcb9c7", 600: "#b98a9e", 700: "#934262", 800: "#7a2242", 900: "#6a1b38", 950: "#52122a" },
  brand: { 50: "#ffffff", 100: "#fff7fa", 200: "#fbeef3", 300: "#f6dce5", 400: "#ffffff", 500: "#f6e6ec", 600: "#8e2a4c", 700: "#7a2242", 800: "#6a1b38", 900: "#5a1530", 950: "#5e1530" },
  wine: { 400: "#a8405e", 500: "#8e2a4c", 900: "#7a2242" },
  ink: "#ffffff",
  onWine: "#ffffff",
  shade: "#2b0a17",
  surface: { side: "#5e1530", canvas: "#5e1530", panel: "#5e1530", raised: "#6a1b38", hover: "#7a2242" },
};
const HAND_TUNED: Record<string, { palette: StudioPalette; sidebar: StudioPalette }> = { wine: { palette: WINE_WORKSPACE, sidebar: WINE_SIDEBAR } };

/** The full theme of one spec (lib/studio-theme-specs.ts). */
export function makeTheme(spec: ThemeSpec): StudioTheme {
  const about = { id: spec.id, label: spec.label, group: spec.group };
  const kept = HAND_TUNED[spec.id];
  if (kept) return { ...kept.palette, ...about, sidebar: kept.sidebar };
  const dark = spec.mode === "dark";
  const ownSidebar = isDark(spec.side[0]) !== dark;
  const palette = makePalette({
    dark,
    canvas: spec.canvas,
    ink: spec.ink,
    muted: spec.muted,
    line: spec.line,
    button: spec.button,
    select: spec.select ?? spec.button,
    side: spec.side[0],
    alsoReadOn: ownSidebar ? [] : [spec.side[0]],
  });
  if (ownSidebar) return { ...palette, ...about, sidebar: makeSidebar(spec) };
  return { ...palette, ...about, ...(spec.side[1] !== spec.ink ? { sideInk: spec.side[1] } : {}) };
}

export const STUDIO_THEMES: Record<StudioThemeId, StudioTheme> = Object.fromEntries(THEME_SPECS.map((s) => [s.id, makeTheme(s)]));

const rgb = (hex: string) => channels(hex).join(" ");

/** success / warning / danger keep their meaning: Tailwind's own colours, turned round in a light palette so they stay readable;
 *  moved a step brighter (dark) or deeper (light) only where the 300 shade would not read on the page or the cards. */
function semantic(t: StudioPalette, name: "emerald" | "amber" | "red" | "rose"): Ramp {
  const base = t.dark ? tw(name) : reverse(tw(name));
  // amber is light by nature: one step darker again on a light page, so warning text stays readable
  if (!t.dark && name === "amber") Object.assign(base, { "300": tw("amber")["800"], "400": tw("amber")["700"] });
  const shifted = (k: number) => Object.fromEntries(SHADES.map((s, i) => [s, base[SHADES[Math.max(0, i - k)]]])) as Ramp;
  for (let k = 0; k < 3; k++) {
    const ramp = shifted(k);
    if ([t.surface.canvas, t.surface.panel].every((bg) => contrast(ramp["300"], bg) >= 4.5)) return ramp;
  }
  return shifted(3);
}

/** The CSS variables of one palette ("R G B" triplets, so Tailwind's opacity modifiers like bg-slate-900/60 keep working). */
export function themeVars(t: StudioPalette): Record<string, string> {
  const v: Record<string, string> = {};
  for (const s of SHADES) {
    v[`--c-slate-${s}`] = rgb(t.slate[s]);
    v[`--c-brand-${s}`] = rgb(t.brand[s]);
  }
  for (const k of ["400", "500", "900"] as const) v[`--c-wine-${k}`] = rgb(t.wine[k]);
  for (const name of ["emerald", "amber", "red", "rose"] as const) {
    const ramp = semantic(t, name);
    for (const s of SHADES) v[`--c-${name}-${s}`] = rgb(ramp[s]);
  }
  v["--c-white"] = rgb(t.ink);
  v["--c-onwine"] = rgb(t.onWine);
  v["--c-black"] = rgb(t.shade);
  for (const [k, hex] of Object.entries(t.surface)) v[`--c-${k}`] = rgb(hex);
  return v;
}

/** All themes as CSS: the default on :root with every variable; every other theme on [data-studio-theme="…"] with the variables
 *  that differ from the default (the rest come from :root); and on each theme's ".bc-side" element the variables in which its
 *  sidebar differs from the theme. Rules for the same element have the same weight, so the later theme rule wins over :root. */
export function studioThemeCss(): string {
  const decls = (vars: Record<string, string>, scheme: boolean) =>
    `${Object.entries(vars)
      .map(([k, v]) => `${k}:${v}`)
      .join(";")}${Object.keys(vars).length ? ";" : ""}color-scheme:${scheme ? "dark" : "light"}`;
  const diff = (vars: Record<string, string>, from: Record<string, string>) => Object.fromEntries(Object.entries(vars).filter(([k, v]) => from[k] !== v));
  const base = themeVars(STUDIO_THEMES[DEFAULT_STUDIO_THEME]);
  const ids = [DEFAULT_STUDIO_THEME, ...STUDIO_THEME_IDS.filter((id) => id !== DEFAULT_STUDIO_THEME)];
  return ids
    .flatMap((id) => {
      const t = STUDIO_THEMES[id];
      const sel = `[data-studio-theme="${id}"]`;
      const vars = themeVars(t);
      const side = t.sidebar ? diff(themeVars(t.sidebar), vars) : t.sideInk ? { "--c-white": rgb(t.sideInk) } : {};
      return [
        id === DEFAULT_STUDIO_THEME ? `:root,${sel}{${decls(vars, t.dark)}}` : `${sel}{${decls(diff(vars, base), t.dark)}}`,
        `${sel} .bc-side{${decls(side, (t.sidebar ?? t).dark)}}`,
      ];
    })
    .join("\n");
}
