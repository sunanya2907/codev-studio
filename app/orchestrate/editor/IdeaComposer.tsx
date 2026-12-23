"use client";
import type { RefObject } from "react";
import { Globe, Mic, Smartphone, Sparkles, Wand2 } from "lucide-react";
import { STANDARD_PRICE_LABEL, TOKEN_PRICE_LABEL, VOICE_PRICE_LABEL, VOICE_TOKEN_LABEL } from "@/lib/plans";
import type { BuildKind } from "@/lib/app-mode";
import { agentsFor } from "./agents";

/**
 * The first screen of the builder: one centred chat box (like a chat app). It is the only thing shown until a build starts;
 * the editor and the preview appear when the build is done. No visible length limit: the hidden cap (IDEA_MAX_CHARS,
 * lib/prompt-limits.ts) only stops a pasted book.
 */
export default function IdeaComposer({
  buildKind,
  onKind,
  prompt,
  onPrompt,
  promptRef,
  maxChars,
  busy,
  isAsking,
  isGenerating,
  isEnhancing,
  billingReady,
  appNeedsPlan,
  tokenBalance,
  buildCost,
  advancedCost,
  onBuild,
  onEnhance,
  onVoice,
}: {
  buildKind: BuildKind;
  onKind: (k: BuildKind) => void;
  prompt: string;
  onPrompt: (v: string) => void;
  promptRef: RefObject<HTMLTextAreaElement | null>;
  maxChars: number;
  busy: boolean;
  isAsking: boolean;
  isGenerating: boolean;
  isEnhancing: boolean;
  billingReady: boolean;
  appNeedsPlan: boolean;
  tokenBalance: number;
  buildCost: number;
  advancedCost: number;
  onBuild: (advanced: boolean) => void;
  onEnhance: () => void;
  onVoice: () => void;
}) {
  const app = buildKind === "app";
  const buildLabel = !billingReady
    ? "Loading..."
    : isAsking
      ? "Preparing questions..."
      : isGenerating
        ? "Starting your agents..."
        : appNeedsPlan
          ? "Upgrade to Build Apps"
          : tokenBalance >= buildCost
            ? `Build ${app ? "App" : "Website"} (${buildCost} Tokens)`
            : `Top Up Tokens (${TOKEN_PRICE_LABEL})`;

  return (
    <div className="w-full max-w-2xl mx-auto px-4 py-10 sm:py-16">
      <h1 className="text-center text-2xl sm:text-3xl font-semibold tracking-tight text-white">
        {app ? "What app do you want to build?" : "What do you want to build?"}
      </h1>
      <p className="mt-2 mb-6 text-center text-sm text-slate-400">
        {app
          ? "Describe your app. Your app agents write the screens, API and database, then check it at phone size."
          : "Describe your website. Your agents write the pages, API and database, then check that it really works."}
      </p>

      <div className="rounded-3xl border border-slate-800 bg-raised p-3 sm:p-4 shadow-xl focus-within:border-brand-500/70 transition">
        <label htmlFor="idea-input" className="sr-only">
          {app ? "Describe the App Idea" : "Describe the Website Idea"}
        </label>
        <textarea
          id="idea-input"
          ref={promptRef}
          value={prompt}
          onChange={(e) => onPrompt(e.target.value.slice(0, maxChars))}
          rows={3}
          autoFocus
          placeholder={
            app
              ? "e.g. A food ordering app for my café: menu, cart, my orders and a profile..."
              : "e.g. A bakery website with online orders, a product admin and customer accounts..."
          }
          className="select-text w-full min-h-[5.5rem] max-h-[45vh] overflow-y-auto resize-none bg-transparent px-2 py-1.5 text-base text-slate-100 placeholder-slate-500 focus:outline-none"
        />

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* What to build: a website or a mobile app (lib/app-mode.ts) */}
          <div role="radiogroup" aria-label="What to build" className="flex gap-1 rounded-xl border border-slate-800 bg-canvas p-1">
            {(
              [
                ["website", "Website", Globe],
                ["app", "App", Smartphone],
              ] as const
            ).map(([kind, label, Icon]) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={buildKind === kind}
                disabled={busy}
                onClick={() => onKind(kind)}
                className={`h-8 px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 transition disabled:opacity-50 ${
                  buildKind === kind ? "bg-wine-500 text-onwine" : "text-slate-400 hover:text-white"
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
              </button>
            ))}
          </div>

          <div className="ml-auto flex items-center gap-2">
            {/* Enhance prompt: the AI rewrites the idea into a fuller one (free) */}
            <button
              type="button"
              onClick={onEnhance}
              disabled={!prompt.trim() || isEnhancing || busy}
              title="Enhance prompt with AI (free)"
              aria-label="Enhance prompt with AI"
              className="w-10 h-10 rounded-xl bg-canvas hover:bg-hover border border-white/10 text-brand-300 transition active:scale-95 flex items-center justify-center disabled:opacity-40"
            >
              <Wand2 className={`w-4 h-4 ${isEnhancing ? "animate-pulse" : ""}`} strokeWidth={1.75} />
            </button>
            {/* Talk to build */}
            <button
              type="button"
              onClick={onVoice}
              disabled={busy}
              title={`Talk to build · ${VOICE_PRICE_LABEL} (${VOICE_TOKEN_LABEL})`}
              aria-label={`Talk to build · ${VOICE_PRICE_LABEL} (${VOICE_TOKEN_LABEL})`}
              className="w-10 h-10 rounded-xl bg-canvas hover:bg-hover border border-white/10 text-white transition active:scale-95 flex items-center justify-center disabled:opacity-40"
            >
              <Mic className="w-4 h-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => onBuild(false)}
              disabled={busy || !billingReady}
              className="h-10 px-4 whitespace-nowrap rounded-xl font-semibold text-xs text-brand-950 bg-brand-400 hover:bg-brand-500 active:scale-[0.99] transition flex items-center gap-2 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              {buildLabel}
            </button>
          </div>
        </div>
      </div>

      {appNeedsPlan && (
        <p className="mt-3 text-center text-xs text-slate-400">
          Apps are part of the paid plans (from {STANDARD_PRICE_LABEL}). Your free tokens can build a website.
        </p>
      )}

      {/* Advanced build: open website questions (pages, admin and user roles, data, rules) */}
      <div className="mt-4 flex justify-center">
        <button
          type="button"
          onClick={() => onBuild(true)}
          disabled={busy || !billingReady || !prompt.trim()}
          title={`Answer 7 detailed questions about pages, admin and user roles, data and rules · ${advancedCost} tokens`}
          className="h-9 px-4 rounded-xl text-[11px] font-bold uppercase tracking-wide text-brand-200 border border-brand-500/40 bg-brand-500/10 hover:bg-brand-500/20 transition flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0 text-brand-300" />
          Advanced Build
          <span className="px-1.5 py-0.5 rounded-md bg-brand-500/25 text-[10px] text-brand-100">{advancedCost} Tokens</span>
        </button>
      </div>

      {/* An App build has its own agents (lib/app-mode.ts): say who works on it */}
      {app && (
        <div className="mt-8" data-testid="app-agents">
          <p className="mb-2 text-center text-[11px] font-semibold uppercase tracking-wider text-slate-500">Your app agents</p>
          <ul className="flex flex-wrap justify-center gap-2">
            {agentsFor("app")
              .filter((a) => a.key !== "flow")
              .map((a) => {
                const Icon = a.icon;
                return (
                  <li key={a.key} className="flex items-center gap-1.5 rounded-full border border-slate-800 bg-panel px-3 py-1.5 text-[11px] text-slate-300">
                    <Icon className="w-3.5 h-3.5 text-brand-300" aria-hidden="true" />
                    {a.role}
                  </li>
                );
              })}
          </ul>
          <p className="mt-3 text-center text-[11px] text-slate-500">
            Every app is opened at phone size (390 × 844, touch) and checked for phone problems before you get it.
          </p>
        </div>
      )}
    </div>
  );
}
