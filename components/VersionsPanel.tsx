"use client";
// Version history of the open build: every saved state, what changed (diff), undo, and restore of any earlier version.
// Opened from the editor's header. Talks to /api/history/<id>/versions and /api/history/<id>/versions/diff.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Clock3, GitCompare, History, Loader2, RotateCcw, Undo2, X, XCircle } from "lucide-react";
import type { FileDiff } from "@/lib/diff";

export type VersionMetaView = {
  id: string;
  number: number;
  parent: number | null;
  kind: "BUILD" | "CUSTOMIZE" | "RESTORE";
  agent: string | null;
  label: string;
  status: "SAVED" | "CHECKING" | "FAILED";
  error: string | null;
  createdAt: string;
  verified: boolean | null;
};
export type RestoredVersion = VersionMetaView & { spec: string; frontend: string; backend: string; database: string; qa: string | null; flow: string | null };

type ListBody = { versions: VersionMetaView[]; current: number | null; checking: number | null; canUndo: boolean };
type DiffBody = { from: number | null; to: number; files: FileDiff[]; truncated: boolean; note?: string };

const PART: Record<string, string> = { spec: "SRS", frontend: "UI", backend: "API", database: "Database", qa: "QA report", flow: "Flowcharts" };

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function StatusBadge({ v, isCurrent }: { v: VersionMetaView; isCurrent: boolean }) {
  if (v.status === "CHECKING")
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2 py-0.5">
        <Loader2 className="w-3 h-3 animate-spin" aria-hidden /> Checking
      </span>
    );
  if (v.status === "FAILED")
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-full px-2 py-0.5">
        <XCircle className="w-3 h-3" aria-hidden /> Not saved
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      {isCurrent && <span className="text-[10px] font-bold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2 py-0.5">Current</span>}
      {v.verified === true && (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-300" title="Built, run and tested before it was saved">
          <CheckCircle2 className="w-3 h-3" aria-hidden /> Verified
        </span>
      )}
    </span>
  );
}

function DiffView({ diff }: { diff: DiffBody }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (diff.note) return <p className="text-xs text-slate-400 p-3">{diff.note}</p>;
  if (!diff.files.length) return <p className="text-xs text-slate-400 p-3">No differences: the code of these two versions is the same.</p>;
  const total = diff.files.reduce((a, f) => ({ add: a.add + f.added, del: a.del + f.removed }), { add: 0, del: 0 });
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] text-slate-400">
        Version {diff.from} → {diff.to}: {diff.files.length} file{diff.files.length === 1 ? "" : "s"} changed,{" "}
        <span className="text-emerald-300">+{total.add}</span> <span className="text-rose-300">−{total.del}</span>
        {diff.truncated && " (large change: some files are summarised)"}
      </p>
      {diff.files.map((f) => {
        const isOpen = open[f.path] ?? diff.files.length <= 3;
        return (
          <div key={f.path} className="rounded-lg border border-slate-800 overflow-hidden">
            <button
              type="button"
              onClick={() => setOpen((o) => ({ ...o, [f.path]: !isOpen }))}
              aria-expanded={isOpen}
              className="w-full flex items-center gap-2 px-3 py-2 bg-slate-900 hover:bg-slate-800 text-left"
            >
              {isOpen ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" aria-hidden /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" aria-hidden />}
              <span className="font-mono text-[11px] text-slate-200 truncate flex-1">{f.path}</span>
              <span className="text-[10px] uppercase tracking-wide text-slate-500">{f.status}</span>
              <span className="text-[11px] text-emerald-300">+{f.added}</span>
              <span className="text-[11px] text-rose-300">−{f.removed}</span>
            </button>
            {isOpen &&
              (f.tooLarge ? (
                <p className="text-[11px] text-slate-400 px-3 py-2">This file is too large to show line by line.</p>
              ) : (
                <div className="overflow-x-auto bg-[#0A1310]">
                  <table className="w-full font-mono text-[11px] leading-5 border-collapse">
                    <tbody>
                      {f.hunks.map((h, hi) => (
                        <React.Fragment key={hi}>
                          <tr>
                            <td colSpan={3} className="px-3 py-0.5 text-emerald-300/80 bg-emerald-500/5">
                              @@ line {h.oldStart} → {h.newStart} @@
                            </td>
                          </tr>
                          {h.lines.map((l, li) => (
                            <tr key={li} className={l.type === "add" ? "bg-emerald-500/10" : l.type === "del" ? "bg-rose-500/10" : ""}>
                              <td className="select-none text-right pr-2 pl-2 text-slate-600 w-10">{l.oldNo ?? ""}</td>
                              <td className="select-none text-right pr-2 text-slate-600 w-10">{l.newNo ?? ""}</td>
                              <td className={`whitespace-pre pr-3 ${l.type === "add" ? "text-emerald-200" : l.type === "del" ? "text-rose-200" : "text-slate-300"}`}>
                                <span className="select-none text-slate-500">{l.type === "add" ? "+ " : l.type === "del" ? "− " : "  "}</span>
                                {l.text}
                              </td>
                            </tr>
                          ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}

export default function VersionsPanel({
  historyId,
  onClose,
  onRestored,
  refreshKey = 0,
}: {
  historyId: string;
  onClose: () => void;
  /** A version was restored (or undone): the editor shows its code. */
  onRestored: (v: RestoredVersion) => void;
  /** Change it to reload the list (for example after a customization was saved). */
  refreshKey?: number;
}) {
  const [data, setData] = useState<ListBody | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [diff, setDiff] = useState<{ forNumber: number; body: DiffBody | null; error?: string } | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const fetchList = useCallback(async (): Promise<ListBody> => {
    const res = await fetch(`/api/history/${encodeURIComponent(historyId)}/versions`, { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Version history could not be loaded.");
    return body as ListBody;
  }, [historyId]);
  const load = useCallback(
    () =>
      fetchList().then(
        (body) => {
          setData(body);
          setError("");
        },
        (e) => setError(e instanceof Error ? e.message : "Version history could not be loaded."),
      ),
    [fetchList],
  );

  useEffect(() => {
    let live = true;
    fetchList().then(
      (body) => {
        if (live) {
          setData(body);
          setError("");
        }
      },
      (e) => live && setError(e instanceof Error ? e.message : "Version history could not be loaded."),
    );
    return () => {
      live = false;
    };
  }, [fetchList, refreshKey]);

  // while a change is being checked, refresh the list now and then so its badge turns into Saved / Not saved
  useEffect(() => {
    if (!data?.checking) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [data?.checking, load]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const showDiff = async (v: VersionMetaView) => {
    if (diff?.forNumber === v.number) return setDiff(null);
    setDiff({ forNumber: v.number, body: null });
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(historyId)}/versions/diff?to=${v.number}`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "The comparison could not be loaded.");
      setDiff({ forNumber: v.number, body: body as DiffBody });
    } catch (e) {
      setDiff({ forNumber: v.number, body: null, error: e instanceof Error ? e.message : "The comparison could not be loaded." });
    }
  };

  const act = async (action: "undo" | "restore", number?: number) => {
    setBusy(action === "undo" ? "undo" : `restore-${number}`);
    setError("");
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(historyId)}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "undo" ? { action } : { action, number }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "That did not work. Please try again.");
      onRestored(body.version as RestoredVersion);
      setConfirming(null);
      setDiff(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work. Please try again.");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="versions-title"
        onClick={(e) => e.stopPropagation()}
        className="h-full w-full max-w-2xl bg-[#0C1612] border-l border-slate-800 shadow-2xl flex flex-col"
      >
        <header className="flex items-center gap-3 px-4 sm:px-5 py-4 border-b border-slate-800">
          <History className="w-5 h-5 text-emerald-300" aria-hidden />
          <div className="flex-1 min-w-0">
            <h2 id="versions-title" className="text-sm font-bold text-white">
              Version history
            </h2>
            <p className="text-[11px] text-slate-400">Every saved state of this app. Changes to the UI, API and database are tested before they are saved.</p>
          </div>
          <button
            type="button"
            onClick={() => void act("undo")}
            disabled={!data?.canUndo || !!busy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy === "undo" ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <Undo2 className="w-3.5 h-3.5" aria-hidden />}
            Undo
          </button>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close version history" className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800">
            <X className="w-4 h-4" aria-hidden />
          </button>
        </header>

        {error && (
          <p role="alert" className="mx-4 sm:mx-5 mt-3 text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-3 flex flex-col gap-2">
          {!data && !error && (
            <p className="text-xs text-slate-400 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> Loading versions…
            </p>
          )}
          {data && !data.versions.length && <p className="text-xs text-slate-400">This build has not finished yet, so it has no versions.</p>}
          {data?.versions.map((v) => {
            const isCurrent = v.number === data.current;
            return (
              <div key={v.id} className={`rounded-xl border ${isCurrent ? "border-emerald-500/40" : "border-slate-800"} bg-[#111C18] p-3`}>
                <div className="flex items-start gap-3">
                  <span className="shrink-0 w-9 text-center font-mono text-xs font-bold text-slate-300 bg-slate-800 rounded-md py-1">v{v.number}</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] uppercase tracking-wide text-slate-500">
                        {v.kind === "BUILD" ? "Build" : v.kind === "RESTORE" ? "Restore" : `Change · ${PART[v.agent ?? ""] ?? v.agent}`}
                      </span>
                      <StatusBadge v={v} isCurrent={isCurrent} />
                    </div>
                    <p className="text-xs text-slate-200 mt-1 break-words">{v.label}</p>
                    {v.status === "FAILED" && v.error && <p className="text-[11px] text-rose-300/90 mt-1 break-words">{v.error}</p>}
                    <p className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
                      <Clock3 className="w-3 h-3" aria-hidden /> {when(v.createdAt)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 mt-2 pl-12 flex-wrap">
                  {v.number > 1 && (
                    <button
                      type="button"
                      onClick={() => void showDiff(v)}
                      aria-expanded={diff?.forNumber === v.number}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-300 border border-slate-700 hover:bg-slate-800"
                    >
                      <GitCompare className="w-3.5 h-3.5" aria-hidden /> What changed
                    </button>
                  )}
                  {v.status === "SAVED" && !isCurrent && (
                    confirming === v.number ? (
                      <span className="inline-flex items-center gap-2 text-[11px] text-slate-300">
                        Bring back version {v.number}? Your current version stays in the history.
                        <button
                          type="button"
                          onClick={() => void act("restore", v.number)}
                          disabled={!!busy || data.checking !== null}
                          className="px-2.5 py-1 rounded-md font-bold bg-emerald-500 hover:bg-emerald-400 text-emerald-950 disabled:opacity-40"
                        >
                          {busy === `restore-${v.number}` ? "Restoring…" : "Restore"}
                        </button>
                        <button type="button" onClick={() => setConfirming(null)} className="px-2 py-1 rounded-md text-slate-400 hover:text-white">
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirming(v.number)}
                        disabled={!!busy || data.checking !== null}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold text-emerald-200 border border-emerald-500/40 hover:bg-emerald-500/10 disabled:opacity-40"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden /> Restore
                      </button>
                    )
                  )}
                </div>
                {diff?.forNumber === v.number && (
                  <div className="mt-3">
                    {diff.error ? (
                      <p className="text-xs text-rose-300">{diff.error}</p>
                    ) : diff.body ? (
                      <DiffView diff={diff.body} />
                    ) : (
                      <p className="text-xs text-slate-400 flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> Comparing…
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </aside>
    </div>
  );
}
