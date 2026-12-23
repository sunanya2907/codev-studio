"use client";
// The light / dark switch. It lives in the profile menu (app/orchestrate/editor/ProfileMenu.tsx), under Theme: no top bar carries a
// light / dark button any more. It switches the studio to the same theme in the other mode, or to Luxe light / Luxe when the theme
// has no pair (lib/studio-theme-options.ts oppositeModeTheme). Every colour comes from the theme.
import { Moon, Sun } from "lucide-react";
import { oppositeModeTheme, studioThemeOption } from "@/lib/studio-theme-options";
import { applyStudioTheme, useStudioTheme } from "@/components/useStudioTheme";

export default function ThemeToggle() {
  const id = useStudioTheme();
  const dark = studioThemeOption(id).mode === "dark";
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={dark}
      onClick={() => applyStudioTheme(oppositeModeTheme(id))}
      aria-label={label}
      title={label}
      className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
    >
      {dark ? <Moon className="w-4 h-4 text-slate-400" aria-hidden="true" /> : <Sun className="w-4 h-4 text-slate-400" aria-hidden="true" />}
      Dark mode
      {/* the switch: filled and to the right when dark mode is on */}
      <span aria-hidden="true" className={`ml-auto flex h-5 w-9 items-center rounded-full border p-0.5 transition ${dark ? "justify-end border-brand-400 bg-brand-500/30" : "justify-start border-slate-700 bg-canvas"}`}>
        <span className={`h-3.5 w-3.5 rounded-full ${dark ? "bg-brand-400" : "bg-slate-500"}`} />
      </span>
    </button>
  );
}
