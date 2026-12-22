"use client";
// The theme chooser (profile menu → Theme): every studio theme in the order of lib/studio-theme-specs.ts, by group, each with its
// three colours (sidebar, page, button) and whether it is light or dark. A click, or the arrow keys, puts the theme on the studio at
// once and keeps it in this browser. It opens over the whole page (a portal on <body>), so it takes the theme's colours and not the
// sidebar's. Focus stays inside while it is open; Escape or Close closes it and gives focus back to the menu item.
import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { STUDIO_THEME_GROUPS, STUDIO_THEME_OPTIONS } from "@/lib/studio-theme-options";
import { applyStudioTheme, useStudioTheme } from "@/components/useStudioTheme";

const SECTIONS = STUDIO_THEME_GROUPS.map((group) => ({ group, themes: STUDIO_THEME_OPTIONS.filter((o) => o.group === group) }));
const ORDER = SECTIONS.flatMap((s) => s.themes);
const STEP = new Map([["ArrowRight", 1], ["ArrowDown", 1], ["ArrowLeft", -1], ["ArrowUp", -1]]);

export default function ThemeChooser({ onClose, returnFocus }: { onClose: () => void; returnFocus?: RefObject<HTMLElement | null> }) {
  const selected = useStudioTheme();
  const box = useRef<HTMLDivElement>(null);
  const card = (id: string) => box.current?.querySelector<HTMLElement>(`[data-theme="${id}"]`);

  // on open: focus the chosen theme; on close: focus goes back to the menu item that opened the chooser
  useEffect(() => {
    const back = returnFocus?.current ?? (document.activeElement as HTMLElement | null);
    (box.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? box.current?.querySelector<HTMLElement>("button"))?.focus();
    return () => back?.focus();
  }, [returnFocus]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // the profile menu below stays open
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    // Tab and Shift+Tab go round inside the chooser: Close, then the chosen theme (the arrow keys move between themes)
    const stops = [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"])') ?? [])];
    if (!stops.length) return;
    const [first, last] = [stops[0], stops[stops.length - 1]];
    const inside = box.current?.contains(document.activeElement);
    if (e.shiftKey ? !inside || document.activeElement === first : !inside || document.activeElement === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };

  // the arrow keys, Home and End move to another theme and put it on at once (a live preview)
  const onArrows = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = ORDER.findIndex((o) => o.id === selected);
    const step = STEP.get(e.key);
    const next = e.key === "Home" ? 0 : e.key === "End" ? ORDER.length - 1 : step ? (at + step + ORDER.length) % ORDER.length : -1;
    if (next < 0) return;
    e.preventDefault();
    applyStudioTheme(ORDER[next].id);
    card(ORDER[next].id)?.focus();
  };

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-4">
      <button type="button" tabIndex={-1} aria-label="Close the theme chooser" onClick={onClose} className="absolute inset-0 cursor-default bg-black/70" />
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="theme-chooser-title"
        onKeyDown={onKeyDown}
        className="relative flex max-h-[85dvh] w-full max-w-2xl flex-col rounded-t-2xl border border-slate-800 bg-raised text-white sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-5 py-4">
          <div className="min-w-0">
            <h2 id="theme-chooser-title" className="text-base font-semibold">
              Theme
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">The studio changes at once. Your choice is kept in this browser.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white hover:border-brand-400 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            Close
          </button>
        </div>
        <div
          role="radiogroup" aria-label="Studio theme"
          onKeyDown={onArrows}
          className="space-y-5 overflow-y-auto overscroll-contain px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          {SECTIONS.map(({ group, themes }, i) => (
            <div key={group} role="group" aria-labelledby={`theme-group-${i}`}>
              <h3 id={`theme-group-${i}`} className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {group}
              </h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {themes.map((o) => {
                  const on = o.id === selected;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      tabIndex={on ? 0 : -1}
                      data-theme={o.id}
                      onClick={() => applyStudioTheme(o.id)}
                      className={`flex min-w-0 items-center gap-2.5 rounded-xl border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 ${
                        on ? "border-brand-400 bg-hover" : "border-slate-800 hover:border-slate-600"
                      }`}
                    >
                      {/* sidebar, page and button colour of the theme */}
                      <span aria-hidden="true" className="flex h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-slate-700">
                        {o.swatch.map((c, n) => (
                          <span key={n} className="h-full flex-1" style={{ background: c }} />
                        ))}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-white">{o.label}</span>
                        <span className="block text-[11px] text-slate-300">{o.mode === "dark" ? "Dark" : "Light"}</span>
                      </span>
                      {on && <Check className="h-4 w-4 shrink-0 text-brand-300" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
