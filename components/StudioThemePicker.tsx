"use client";
// Lets a person choose the studio's colours (lib/studio-themes.ts). The choice is saved in this browser and applied at once by
// changing data-studio-theme on <html>; the script in app/layout.tsx applies it before the next page paints.
import { useSyncExternalStore } from "react";
import { Check } from "lucide-react";
import { DEFAULT_STUDIO_THEME, isStudioTheme, STUDIO_THEME_KEY, STUDIO_THEME_OPTIONS, type StudioThemeId } from "@/lib/studio-theme-options";

const subscribe = (onChange: () => void) => {
  const o = new MutationObserver(onChange);
  o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-studio-theme"] });
  return () => o.disconnect();
};
const current = (): StudioThemeId => {
  const t = document.documentElement.getAttribute("data-studio-theme");
  return isStudioTheme(t) ? t : DEFAULT_STUDIO_THEME;
};

export function applyStudioTheme(id: StudioThemeId) {
  document.documentElement.setAttribute("data-studio-theme", id);
  try {
    localStorage.setItem(STUDIO_THEME_KEY, id);
  } catch {}
}

export default function StudioThemePicker({ compact = false }: { compact?: boolean }) {
  const selected = useSyncExternalStore(subscribe, current, () => DEFAULT_STUDIO_THEME);
  return (
    <div role="radiogroup" aria-label="Studio theme" className={compact ? "flex flex-wrap gap-2" : "grid grid-cols-1 gap-1"}>
      {STUDIO_THEME_OPTIONS.map((t) => {
        const on = t.id === selected;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={on}
            title={t.label}
            onClick={() => applyStudioTheme(t.id)}
            className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition ${
              on ? "border-brand-400 bg-hover text-white" : "border-slate-800 text-slate-300 hover:border-slate-600"
            }`}
          >
            <span className="flex shrink-0 overflow-hidden rounded-full border border-slate-700" aria-hidden="true">
              {t.swatch.map((c, i) => (
                <span key={i} className="h-4 w-2" style={{ background: c }} />
              ))}
            </span>
            {!compact && <span className="truncate">{t.label}</span>}
            {compact && <span className="sr-only">{t.label}</span>}
            {on && !compact && <Check className="ml-auto h-3.5 w-3.5 text-brand-300" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
