// The studio's own colours (not the generated websites: those have lib/design). Every colour of the studio comes from CSS
// variables set here, so a user can switch the whole studio with one attribute on <html> (data-studio-theme). Made fresh (none of
// the earlier palettes are kept): the default "Wine and white" is a deep wine sidebar next to a clean white workspace with wine
// buttons; "White and wine" is white everywhere; "Dark wine" is a clean true wine with white text and white buttons.
//
// Tailwind (tailwind.config.ts) maps its colour names to these variables: slate (the greys), brand (the main accent), wine (the
// selected switch), white (the text colour, "ink"), black (the overlay colour), the semantic emerald / amber / red / rose, and the
// surfaces side, canvas, panel, raised and hover. A light palette turns the ramps round (950 is the lightest), so the same class
// names work everywhere. A theme can give the editor's sidebar (class "bc-side") a palette of its own: the variables are set again
// on that element, so everything inside it (menus too) takes the sidebar's colours. Pure data and string building: used by the root
// layout (server) and by the tests.
import twColors from "tailwindcss/colors";
import { DEFAULT_STUDIO_THEME, STUDIO_THEME_IDS, type StudioThemeId } from "@/lib/studio-theme-options";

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
export type StudioTheme = StudioPalette & { id: StudioThemeId; label: string; /** the editor sidebar's own palette, if it differs */ sidebar?: StudioPalette };

const reverse = (r: Ramp): Ramp => Object.fromEntries(SHADES.map((s, i) => [s, r[SHADES[SHADES.length - 1 - i]]])) as Ramp;
const tw = (name: "emerald" | "amber" | "red" | "rose"): Ramp => {
  const p = (twColors as unknown as Record<string, Record<string, string>>)[name];
  return Object.fromEntries(SHADES.map((s) => [s, p[s]])) as Ramp;
};

// White workspace: white pages and cards, text #2B1520, muted #6B5560, lines #EFE3E8, wine #7A1F3D buttons with white text.
const WHITE: StudioPalette = {
  dark: false,
  slate: { 50: "#2b1520", 100: "#361f2b", 200: "#3f2833", 300: "#4f3541", 400: "#6b5560", 500: "#76606b", 600: "#a8949e", 700: "#dccad2", 800: "#efe3e8", 900: "#ffffff", 950: "#fdfbfc" },
  brand: { 50: "#3a0f20", 100: "#4a1428", 200: "#5a1830", 300: "#651832", 400: "#7a1f3d", 500: "#6a1a35", 600: "#e3c3d0", 700: "#f0d9e2", 800: "#f3e3ea", 900: "#f8eef2", 950: "#ffffff" },
  wine: { 400: "#8e2a4c", 500: "#7a1f3d", 900: "#f3e3ea" },
  ink: "#2b1520",
  onWine: "#ffffff",
  shade: "#2b1520",
  surface: { side: "#faf5f7", canvas: "#ffffff", panel: "#ffffff", raised: "#fcf9fa", hover: "#f3e3ea" },
};

// Deep wine sidebar: #5E1530 with white text, #7A2242 for "New chat", selected rows and lines; white buttons with wine text.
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

// Clean dark wine everywhere: sidebar #3A0D20, page #430F26, cards #47112A, white text, white buttons with wine text.
const DARK_WINE: StudioPalette = {
  dark: true,
  slate: { 50: "#ffffff", 100: "#fff7fa", 200: "#fbeef3", 300: "#f3dce5", 400: "#e9ccd7", 500: "#d4b0bf", 600: "#a87a8e", 700: "#7a2d4c", 800: "#5a1631", 900: "#47112a", 950: "#3a0d20" },
  brand: { 50: "#ffffff", 100: "#fff7fa", 200: "#fbeef3", 300: "#f6dce5", 400: "#ffffff", 500: "#f6e6ec", 600: "#8e2a4c", 700: "#7a2242", 800: "#6a1b38", 900: "#5a1530", 950: "#5e1530" },
  wine: { 400: "#f6dce5", 500: "#ffffff", 900: "#5a1631" },
  ink: "#ffffff",
  onWine: "#5e1530",
  shade: "#1f0611",
  surface: { side: "#3a0d20", canvas: "#430f26", panel: "#47112a", raised: "#4f142f", hover: "#5a1631" },
};

export const STUDIO_THEMES: Record<StudioThemeId, StudioTheme> = {
  // Default: the chosen option 2, a wine sidebar next to a white workspace.
  wine: { ...WHITE, id: "wine", label: "Wine and white", surface: { ...WHITE.surface, side: WINE_SIDEBAR.surface.side }, sidebar: WINE_SIDEBAR },
  white: { ...WHITE, id: "white", label: "White and wine" },
  dark: { ...DARK_WINE, id: "dark", label: "Dark wine" },
};

const rgb = (hex: string) => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(" ");
};

/** The CSS variables of one theme ("R G B" triplets, so Tailwind's opacity modifiers like bg-slate-900/60 keep working). */
export function themeVars(t: StudioPalette): Record<string, string> {
  const v: Record<string, string> = {};
  for (const s of SHADES) {
    v[`--c-slate-${s}`] = rgb(t.slate[s]);
    v[`--c-brand-${s}`] = rgb(t.brand[s]);
  }
  for (const k of ["400", "500", "900"] as const) v[`--c-wine-${k}`] = rgb(t.wine[k]);
  // success / warning / danger keep their meaning: Tailwind's own colours, turned round in a light theme so they stay readable
  for (const name of ["emerald", "amber", "red", "rose"] as const) {
    const ramp = t.dark ? tw(name) : reverse(tw(name));
    // amber is light by nature: one step darker again on a light page, so warning text stays readable
    if (!t.dark && name === "amber") Object.assign(ramp, { "300": tw("amber")["800"], "400": tw("amber")["700"] });
    for (const s of SHADES) v[`--c-${name}-${s}`] = rgb(ramp[s]);
  }
  v["--c-white"] = rgb(t.ink);
  v["--c-onwine"] = rgb(t.onWine);
  v["--c-black"] = rgb(t.shade);
  for (const [k, hex] of Object.entries(t.surface)) v[`--c-${k}`] = rgb(hex);
  return v;
}

/** All themes as CSS: the default on :root, every theme on [data-studio-theme="…"], and each theme's sidebar palette on its
 *  ".bc-side" element (the theme's own palette again when it has none, so switching themes never leaves old sidebar colours). */
export function studioThemeCss(): string {
  const block = (sel: string, p: StudioPalette) =>
    `${sel}{${Object.entries(themeVars(p))
      .map(([k, v]) => `${k}:${v}`)
      .join(";")};color-scheme:${p.dark ? "dark" : "light"}}`;
  return STUDIO_THEME_IDS.flatMap((id) => {
    const t = STUDIO_THEMES[id];
    const sel = `[data-studio-theme="${id}"]`;
    return [block(id === DEFAULT_STUDIO_THEME ? `:root,${sel}` : sel, t), block(`${sel} .bc-side`, t.sidebar ?? t)];
  }).join("\n");
}
