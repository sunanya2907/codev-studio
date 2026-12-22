"use client";
import { CheckCircle2, ChevronDown, Lock } from "lucide-react";
import { STANDARD_PRICE_LABEL } from "@/lib/plans";
import { AGENTS } from "./agents";
import type { Tier } from "./useBilling";

/** The agent tabs in the sidebar (icons only when the sidebar is narrow). Free plan: every agent shows as locked. */
export default function AgentPipeline({
  sidebarOpen,
  open,
  onToggle,
  ready,
  tier,
  activeIndex,
  onSelect,
}: {
  sidebarOpen: boolean;
  open: boolean;
  onToggle: () => void;
  ready: boolean; // the remembered open/closed setting has been read
  tier: Tier;
  activeIndex: number;
  onSelect: (index: number) => void;
}) {
  return (
    <div className="px-3 pb-3 pt-1 space-y-1.5">
      {sidebarOpen ? (
        <button
          onClick={onToggle}
          aria-expanded={open}
          title={open ? "Hide agents" : "Show agents"}
          className="group w-full flex items-center justify-between px-1 pb-1"
        >
          <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 group-hover:text-white transition">
            Multi-Agent Pipeline
            <ChevronDown
              className={`w-3 h-3 transition-transform ${open ? "" : "-rotate-90"}`}
            />
          </span>
          <span className="text-[10px] text-emerald-400 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse text-emerald-950" />
            {tier === "FREE" ? "1/5" : "5/5"}
          </span>
        </button>
      ) : (
        <div className="border-t border-slate-800/80 mb-2" />
      )}

      {ready && (open || !sidebarOpen) && AGENTS.map((agent, index) => {
        const Icon = agent.icon;
        const isSelected = activeIndex === index;
        const isLocked = tier === "FREE" && !agent.freeAccessible;

        return (
          <button
            key={agent.id}
            onClick={() => onSelect(index)}
            title={`${agent.name}${agent.role ? ` • ${agent.role}` : ""}${isLocked ? " (Locked)" : ""}`}
            className={`w-full flex items-center ${
              sidebarOpen ? "justify-between px-2.5 py-2" : "justify-center p-1.5"
            } rounded-xl border text-left transition-all ${
              isSelected
                ? "bg-gradient-to-r from-emerald-500/25 via-emerald-500/20 to-transparent border-emerald-500 text-white shadow-md shadow-emerald-950/50"
                : "bg-[#12201B]/70 hover:bg-[#12201B] border-slate-800/80 text-slate-300"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`relative w-8 h-8 shrink-0 rounded-lg bg-gradient-to-br ${agent.badgeColor} flex items-center justify-center text-white shadow`}
              >
                <Icon className="w-4 h-4" />
                {!sidebarOpen && isLocked && (
                  <Lock className="absolute -top-1 -right-1 w-3 h-3 text-emerald-400 bg-[#060D0A] rounded-full p-[1px]" />
                )}
              </div>
              {sidebarOpen && (
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate">
                    {agent.name}
                    {agent.role && (
                      <span className="text-[10px] font-normal text-slate-400">
                        {" "}• {agent.role}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-slate-400">
                    {isLocked ? "Locked on Free Plan" : "Editable Buffer"}
                  </span>
                </div>
              )}
            </div>

            {sidebarOpen &&
              (isLocked ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-semibold flex items-center gap-1">
                  <Lock className="w-3 h-3" /> {STANDARD_PRICE_LABEL}
                </span>
              ) : (
                <CheckCircle2
                  className={`shrink-0 w-4 h-4 ${
                    isSelected ? "text-emerald-400" : "text-emerald-500/60"
                  }`}
                />
              ))}
          </button>
        );
      })}
    </div>
  );
}
