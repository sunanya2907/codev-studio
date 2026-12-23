"use client";

// The build progress panel: every stage from the moment Build is pressed until the build is completely finished (or stops).
// What it shows comes from lib/build-progress.ts (the build's events turned into stages, a "now" line and a bar that never
// stands still); this file only draws it, and moves the clock once a second.
import React, { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, Check, Clock, Database, FilePlus, GitBranch, Layers, Layout, ListChecks, Loader2, MessageCircleQuestion, Minus, Server, ShieldCheck, Wrench, X } from "lucide-react";
import { duration, progressView, type BuildProgressState, type StageKey, type StageStatus } from "@/lib/build-progress";

const ICONS: Record<StageKey, React.ElementType> = { spec: Layers, database: Database, backend: Server, frontend: Layout, check: ListChecks, repair: Wrench, pages: FilePlus, qa: ShieldCheck, flow: GitBranch };

const ROW: Record<StageStatus, string> = {
  done: "border-emerald-500/30 bg-emerald-500/10",
  working: "border-brand-500/60 bg-brand-500/10",
  failed: "border-red-500/40 bg-red-500/10",
  waiting: "border-slate-800 bg-slate-900/50 opacity-60",
  skipped: "border-slate-800 bg-slate-900/50 opacity-50",
};
const TILE: Record<StageStatus, string> = {
  done: "bg-emerald-500/20 text-emerald-300",
  working: "bg-brand-500/20 text-brand-200",
  failed: "bg-red-500/20 text-red-300",
  waiting: "bg-slate-800 text-slate-500",
  skipped: "bg-slate-800 text-slate-500",
};
const SUB: Record<StageStatus, string> = {
  done: "text-emerald-300",
  working: "text-brand-200 font-bold",
  failed: "text-red-300 font-bold",
  waiting: "text-slate-500",
  skipped: "text-slate-600",
};

const secs = (s: number | null) => (s === null ? "" : duration(s * 1000));
function badge(status: StageStatus, seconds: number | null) {
  if (status === "working") return `Working${seconds === null ? "" : ` · ${secs(seconds)}`}`;
  if (status === "done") return `Done${seconds ? ` · ${secs(seconds)}` : ""}`;
  return status === "failed" ? "Failed" : status === "skipped" ? "Skipped" : "Waiting";
}
function SubIcon({ status }: { status: StageStatus }) {
  if (status === "done") return <Check className="w-3 h-3 shrink-0" />;
  if (status === "working") return <Loader2 className="w-3 h-3 shrink-0 animate-spin" />;
  if (status === "failed") return <X className="w-3 h-3 shrink-0" />;
  return <Minus className="w-3 h-3 shrink-0" />;
}

/**
 * The live build panel. `inline`: it fills the building screen of the editor (the editor and the chat column are hidden while
 * a build runs); without it, it covers its container (the old overlay). `app`: an App build (app agents and words).
 */
export default function BuildProgress({
  free,
  progress,
  app = false,
  inline = false,
  onAnswer,
}: {
  free: boolean;
  progress: BuildProgressState;
  app?: boolean;
  inline?: boolean;
  /** Sends the person's answer to the build's open question (POST /api/orchestrate/jobs/<id>/answer). false = not sent. */
  onAnswer?: (qid: number, choice: string) => Promise<boolean>;
}) {
  const [sending, setSending] = useState<{ qid: number; choice: string } | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // an event can arrive between two ticks: never show a moment before the newest news
  const view = progressView(progress, Math.max(now, progress.lastEventAt), { free, app });
  const workingKey = view.rows.find((r) => r.status === "working")?.key ?? "";

  // the row that is working is always visible, also on a small screen where the panel scrolls
  useEffect(() => {
    if (workingKey) box.current?.querySelector('[data-working="true"]')?.scrollIntoView({ block: "nearest" });
  }, [workingKey]);

  return (
    <div ref={box} data-testid="build-progress" className={`${inline ? "relative flex-1 min-h-0" : "absolute inset-0 z-20 bg-canvas/95 backdrop-blur-sm"} flex p-4 sm:p-6 overflow-y-auto`}>
      <div className="w-full max-w-lg m-auto">
        {/* screen readers hear a new stage, not every second */}
        <p role="status" aria-live="polite" className="sr-only">{view.announce}</p>
        <div className="flex items-center gap-3 mb-1">
          {view.failed ? <AlertTriangle className="w-5 h-5 text-red-300" /> : view.finished ? <Check className="w-5 h-5 text-emerald-300" /> : <Loader2 className="w-5 h-5 text-brand-300 animate-spin" />}
          <h3 className="text-lg font-semibold text-white">{view.title}</h3>
        </div>
        <p className={`text-sm mb-2 ${view.failed ? "text-red-200" : "text-slate-200"}`}>{view.now}</p>
        {view.notice && <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2 mb-2">{view.notice}</p>}
        {view.question && (
          // a key moment: the build waits for the person (the time limit is paused); no answer in time = the safe default
          <div data-testid="build-question" role="group" aria-label="A question from your build" className="mb-3 rounded-2xl border border-brand-500/50 bg-brand-500/10 p-3.5">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-brand-300 mb-1">
              <MessageCircleQuestion className="w-3.5 h-3.5" aria-hidden="true" /> Agent 5 asks
            </p>
            <p className="text-sm text-white mb-3">{view.question.question}</p>
            <div className="flex flex-wrap gap-2">
              {view.question.options.map((o) => {
                const picked = sending?.qid === view.question!.qid && sending.choice === o.id;
                return (
                  <button
                    key={o.id}
                    type="button"
                    disabled={!onAnswer || sending?.qid === view.question!.qid}
                    onClick={async () => {
                      if (!onAnswer) return;
                      const qid = view.question!.qid;
                      setSending({ qid, choice: o.id });
                      setSendFailed(false);
                      if (!(await onAnswer(qid, o.id))) {
                        setSending(null);
                        setSendFailed(true);
                      }
                    }}
                    className={`min-h-10 px-3.5 rounded-xl text-xs font-semibold transition disabled:opacity-60 ${
                      picked ? "bg-brand-400 text-brand-950" : o.id === view.question!.defaultId ? "bg-raised border border-white/15 text-white hover:bg-hover" : "bg-brand-400 text-brand-950 hover:bg-brand-500"
                    }`}
                  >
                    {picked ? "Sending..." : o.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-slate-400">
              {sendFailed ? "Your answer could not be sent. Please try again. " : ""}
              No answer in {Math.max(1, Math.ceil(view.question.secondsLeft / 60))} min: &quot;{view.question.defaultLabel}&quot;. The time limit is paused while the build waits.
            </p>
          </div>
        )}
        <p className="text-[11px] text-slate-500 mb-4">You can close this tab; the build keeps running and appears in History.</p>

        <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden mb-2">
          <div
            className="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-300 transition-[width] duration-1000 ease-linear relative overflow-hidden text-brand-950"
            style={{ width: `${Math.max(4, view.percent)}%` }}
          >
            {!view.finished && !view.failed && <span className="absolute inset-0 bc-shimmer" />}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-400 mb-4">
          <span>
            {view.percent}% · {view.lastUpdate}
          </span>
          <span className="flex items-center gap-1.5">
            <Clock className="w-3 h-3" /> {view.elapsed} elapsed · {view.limit}
          </span>
        </div>

        <ul className="space-y-1.5">
          {view.rows.map((r) => {
            const Icon = ICONS[r.key];
            const working = r.status === "working";
            return (
              <li key={r.key} data-working={working ? "true" : undefined} className={`rounded-xl border px-3.5 py-2 transition-all duration-500 ${ROW[r.status]}`}>
                <div className="flex items-center gap-3">
                  <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${TILE[r.status]}`}>
                    {r.status === "done" ? <Check className="w-4 h-4" /> : r.status === "failed" ? <X className="w-4 h-4" /> : <Icon className={`w-4 h-4 ${working ? "animate-pulse" : ""}`} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-bold text-white">{r.name}</span>
                    <span className="block text-[11px] text-slate-400 truncate">{r.detail}</span>
                  </span>
                  <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">
                    {working && <Loader2 className="w-3 h-3 animate-spin text-brand-300" />}
                    {badge(r.status, r.seconds)}
                  </span>
                </div>
                {r.sub && (
                  <ul className="mt-2 ml-11 grid grid-cols-2 gap-x-3 gap-y-1">
                    {r.sub.map((x) => (
                      <li key={x.key} className={`flex items-center gap-1.5 text-[11px] min-w-0 ${SUB[x.status]}`}>
                        <SubIcon status={x.status} />
                        <span className="truncate">{x.label}</span>
                        {x.seconds !== null && x.status !== "skipped" && <span className="ml-auto text-slate-500 font-normal tabular-nums">{secs(x.seconds)}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>

        {view.activity.length > 0 && (
          <div className="mt-4">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              <Activity className="w-3 h-3" /> Activity
            </p>
            <ol className="space-y-0.5">
              {view.activity.map((a, i) => (
                <li key={a.key} className={`flex gap-2 text-[11px] ${i === 0 ? "text-slate-200" : "text-slate-400"}`}>
                  <span className="text-slate-500 tabular-nums shrink-0">{a.time}</span>
                  <span className="min-w-0">{a.text}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {free && (
          <p className="text-[11px] text-slate-500 mt-4">
            Free plan builds your app for the Live Preview. Upgrade to also get the full code, backend, database and QA review.
          </p>
        )}
      </div>
    </div>
  );
}
