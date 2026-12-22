"use client";
import { useEffect } from "react";
import { Github, Globe, Rocket, X } from "lucide-react";

/** "Make your website online" (the globe button at the bottom of the sidebar): deploy live, or push the code to GitHub. */
export default function HostingDialog({
  canDeploy,
  onClose,
  onDeploy,
  onGithub,
}: {
  canDeploy: boolean; // a build is open
  onClose: () => void;
  onDeploy: () => void;
  onGithub: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Host your website">
      <button aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/70 backdrop-blur-sm cursor-default" />
      <div className="relative w-full max-w-md flex flex-col rounded-2xl bg-[#0C1612] border border-slate-800 shadow-2xl">
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-slate-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-300 shrink-0" />
              <h2 className="text-sm font-bold text-white">Host your website</h2>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">Put your code on GitHub, then deploy it on any host.</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/70 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5">
          {canDeploy && (
            <button
              onClick={onDeploy}
              className="mb-3 w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-sm font-bold text-emerald-950 transition flex items-center justify-center gap-2"
            >
              <Rocket className="w-4 h-4" />
              Deploy live (any host, any database)
            </button>
          )}
          <div className="rounded-xl border border-slate-700 bg-slate-800/40 p-4 flex items-center gap-3">
            <div className="w-10 h-10 shrink-0 rounded-lg bg-slate-900 border border-slate-700 flex items-center justify-center">
              <Github className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-white">Push your code to GitHub</p>
              <p className="text-[11px] text-slate-400 leading-snug">Then deploy it on Vercel, Render, Hostinger, GoDaddy or any host.</p>
            </div>
          </div>
          <button
            onClick={onGithub}
            className="mt-3 w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-sm font-bold text-emerald-950 transition flex items-center justify-center gap-2"
          >
            <Github className="w-4 h-4" />
            Push to GitHub
          </button>
        </div>
      </div>
    </div>
  );
}
