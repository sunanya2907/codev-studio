"use client";
import { BellRing, Mail } from "lucide-react";

/**
 * "Notify me by email" (lib/build-notify.ts), for website and app builds alike: an email when the build is ready, when it stopped,
 * and when it waits for an answer. The choice is remembered for the next builds. Hook-free.
 */
export default function NotifyButton({ on, email, note, onToggle }: { on: boolean; email: string; note: string; onToggle: () => void }) {
  return (
    <span className="flex flex-col items-end gap-0.5">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={onToggle}
        title={email ? `Emails go to ${email}` : undefined}
        className={`h-9 px-3 rounded-xl text-xs font-semibold border transition flex items-center gap-1.5 ${
          on ? "bg-brand-500/20 border-brand-500/50 text-brand-200" : "bg-raised border-white/10 text-slate-300 hover:text-white"
        }`}
      >
        {on ? <BellRing className="w-3.5 h-3.5" aria-hidden="true" /> : <Mail className="w-3.5 h-3.5" aria-hidden="true" />}
        {on ? "Email notification on" : "Notify me by email"}
      </button>
      {note && (
        <span role="status" className="text-[10px] text-red-300">
          {note}
        </span>
      )}
    </span>
  );
}
