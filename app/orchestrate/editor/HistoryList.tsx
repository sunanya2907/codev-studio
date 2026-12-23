"use client";
import { isDraftItem, type HistoryItem } from "./agents";

/**
 * The saved builds in the sidebar. A build that is still running cannot be opened. A failed build whose code was kept opens as a
 * draft (its QA tab says what still fails); one that failed before any code was written only says why.
 */
export default function HistoryList({
  items,
  currentId,
  onOpen,
}: {
  items: HistoryItem[];
  currentId: string | null;
  onOpen: (item: HistoryItem) => void;
}) {
  return (
    <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
      {items.length === 0 ? (
        <p className="text-[11px] text-slate-500 text-center py-4 px-2">
          No builds yet. Choose Website or App, describe your idea and click Build.
        </p>
      ) : (
        items.map((item) => (
          <div
            key={item.id}
            onClick={() => {
              if (item.status === "BUILDING") return;
              if (item.status === "FAILED" && !isDraftItem(item)) {
                alert(item.error || "This build failed. Your token was returned.");
                return;
              }
              onOpen(item);
            }}
            className={`p-2.5 rounded-lg border cursor-pointer transition ${
              currentId === item.id
                ? "bg-brand-500/20 border-brand-500/50"
                : "bg-slate-900/80 hover:bg-slate-800 border-slate-800 hover:border-brand-500/50"
            }`}
          >
            <p className="text-[11px] font-semibold text-slate-200 line-clamp-2">{item.prompt}</p>
            <span className="text-[10px] text-slate-500 mt-1 flex items-center gap-2">
              {new Date(item.createdAt).toLocaleDateString()}
              {item.status === "BUILDING" && (
                <span className="px-1.5 py-0.5 rounded-full bg-brand-500/20 text-brand-300 font-bold animate-pulse">Building…</span>
              )}
              {item.status === "FAILED" && (
                <span className="px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-bold">{isDraftItem(item) ? "Draft · not finished" : "Failed · token returned"}</span>
              )}
            </span>
          </div>
        ))
      )}
    </div>
  );
}
