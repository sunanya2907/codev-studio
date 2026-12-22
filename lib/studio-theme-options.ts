// The studio themes a person can pick (each theme's short spec: lib/studio-theme-specs.ts; the full colours: lib/studio-themes.ts).
// Small on purpose: the theme chooser and the light / dark button in the browser import only this and the specs. The choice is
// kept in this browser (localStorage) and set on <html> before the page paints.
import { DEFAULT_THEME_ID, THEME_SPECS, type ThemeSpec } from "@/lib/studio-theme-specs";

export type StudioThemeId = string;
export type StudioThemeGroup = ThemeSpec["group"];
export const STUDIO_THEME_IDS: readonly StudioThemeId[] = THEME_SPECS.map((s) => s.id);
export const DEFAULT_STUDIO_THEME: StudioThemeId = DEFAULT_THEME_ID;
export const STUDIO_THEME_KEY = "bc-studio-theme";

export type StudioThemeOption = {
  id: StudioThemeId;
  label: string;
  group: StudioThemeGroup;
  mode: ThemeSpec["mode"];
  /** sidebar, page and button colour */
  swatch: readonly [string, string, string];
};

/** Every theme in the order of the spec list (also the chooser's order). */
export const STUDIO_THEME_OPTIONS: readonly StudioThemeOption[] = THEME_SPECS.map((s) => ({
  id: s.id,
  label: s.label,
  group: s.group,
  mode: s.mode,
  swatch: [s.side[0], s.canvas, s.button[0]],
}));

/** The chooser's sections, in the order they first appear in the spec list. */
export const STUDIO_THEME_GROUPS: readonly StudioThemeGroup[] = [...new Set(THEME_SPECS.map((s) => s.group))];

const byId = new Map(STUDIO_THEME_OPTIONS.map((o) => [o.id, o]));
const pairs = new Map(THEME_SPECS.map((s) => [s.id, s.pair]));

export const isStudioTheme = (v: unknown): v is StudioThemeId => typeof v === "string" && byId.has(v);

/** A theme's name, group, mode and swatch; the default theme's for an unknown id. */
export const studioThemeOption = (id: StudioThemeId): StudioThemeOption => byId.get(id) ?? byId.get(DEFAULT_STUDIO_THEME)!;

/** Where the light / dark button goes: the theme's pair in the other mode, or else Luxe light from a dark theme and Luxe from a
 *  light one. */
export function oppositeModeTheme(id: StudioThemeId): StudioThemeId {
  const theme = studioThemeOption(id);
  return pairs.get(theme.id) ?? (theme.mode === "dark" ? "luxe-light" : DEFAULT_STUDIO_THEME);
}

/** Runs in <head> before the page paints, so a chosen theme never flashes the default first. Only known themes are applied: an
 *  old or unknown saved name leaves the default (Luxe). */
export const STUDIO_THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(STUDIO_THEME_KEY)});if(${JSON.stringify([...STUDIO_THEME_IDS])}.indexOf(t)>=0)document.documentElement.setAttribute("data-studio-theme",t)}catch(e){}})();`;
