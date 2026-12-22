// The studio theme on <html> (data-studio-theme), for the theme chooser and the light / dark button. Reading follows every change
// at once (a MutationObserver on that attribute); applying sets it and keeps it in this browser, and the script in app/layout.tsx
// puts it back before the next page paints.
import { useSyncExternalStore } from "react";
import { DEFAULT_STUDIO_THEME, isStudioTheme, STUDIO_THEME_KEY, type StudioThemeId } from "@/lib/studio-theme-options";

const subscribe = (onChange: () => void) => {
  const o = new MutationObserver(onChange);
  o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-studio-theme"] });
  return () => o.disconnect();
};
const current = (): StudioThemeId => {
  const t = document.documentElement.getAttribute("data-studio-theme");
  return isStudioTheme(t) ? t : DEFAULT_STUDIO_THEME;
};

/** The theme now on the studio (Luxe on the server and before the page has started in the browser). */
export function useStudioTheme(): StudioThemeId {
  return useSyncExternalStore(subscribe, current, () => DEFAULT_STUDIO_THEME);
}

/** Puts a theme on the whole studio at once and keeps it in this browser. */
export function applyStudioTheme(id: StudioThemeId) {
  document.documentElement.setAttribute("data-studio-theme", id);
  try {
    localStorage.setItem(STUDIO_THEME_KEY, id);
  } catch {}
}
