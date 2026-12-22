"use client";
// The light / dark button (home page header and editor top bar): switches the studio to the same theme in the other mode, or to
// Luxe light / Luxe when the theme has no pair (lib/studio-theme-options.ts oppositeModeTheme). Every colour comes from the theme.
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
      onClick={() => applyStudioTheme(oppositeModeTheme(id))}
      aria-label={label}
      title={label}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-700 text-slate-300 hover:text-white hover:border-brand-400 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
    >
      {dark ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
    </button>
  );
}
