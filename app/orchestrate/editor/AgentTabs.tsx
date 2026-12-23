"use client";
import { Lock } from "lucide-react";
import type { EditorAgent } from "./agents";

/**
 * The agents of a finished build, as tabs above the code (they replaced the "Multi-Agent Pipeline" list in the sidebar).
 * Free plan: each agent's code is locked (the Live Preview works).
 */
export default function AgentTabs({ agents, activeIndex, onSelect, locked }: { agents: readonly EditorAgent[]; activeIndex: number; onSelect: (i: number) => void; locked: boolean }) {
  return (
    <div role="tablist" aria-label="Agents" className="flex min-w-0 items-center gap-1 overflow-x-auto">
      {agents.map((a, i) => {
        const Icon = a.icon;
        const active = i === activeIndex;
        const label = a.role ? `${a.name} · ${a.role}` : a.name;
        return (
          <button
            key={a.key}
            type="button"
            role="tab"
            aria-selected={active}
            title={locked ? `${label} (Locked on Free Plan)` : label}
            onClick={() => onSelect(i)}
            className={`shrink-0 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
              active ? "bg-hover text-white" : "text-slate-400 hover:text-white"
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">{a.role || a.name}</span>
            {locked && <Lock className="w-3 h-3 shrink-0 text-slate-500" aria-label="Locked on Free Plan" />}
          </button>
        );
      })}
    </div>
  );
}
