// The studio themes a user can pick (the colours themselves: lib/studio-themes.ts). Small on purpose: the picker in the browser
// imports only this. The choice is kept in this browser (localStorage) and set on <html> before the page paints.
export const STUDIO_THEME_IDS = ["wine", "white", "dark"] as const;
export type StudioThemeId = (typeof STUDIO_THEME_IDS)[number];
export const DEFAULT_STUDIO_THEME: StudioThemeId = "wine";
export const STUDIO_THEME_KEY = "bc-studio-theme";

/** Names and three swatch colours (sidebar, page, button) for the picker. */
export const STUDIO_THEME_OPTIONS: readonly { id: StudioThemeId; label: string; swatch: readonly [string, string, string] }[] = [
  { id: "wine", label: "Wine and white", swatch: ["#5e1530", "#ffffff", "#7a1f3d"] },
  { id: "white", label: "White and wine", swatch: ["#faf5f7", "#ffffff", "#7a1f3d"] },
  { id: "dark", label: "Dark wine", swatch: ["#3a0d20", "#430f26", "#ffffff"] },
];

export const isStudioTheme = (v: unknown): v is StudioThemeId => typeof v === "string" && (STUDIO_THEME_IDS as readonly string[]).includes(v);

/** Runs in <head> before the page paints, so a chosen theme never flashes the default first. */
export const STUDIO_THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(STUDIO_THEME_KEY)});if(${JSON.stringify([...STUDIO_THEME_IDS])}.indexOf(t)>=0)document.documentElement.setAttribute("data-studio-theme",t)}catch(e){}})();`;
