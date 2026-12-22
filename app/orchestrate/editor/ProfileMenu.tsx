"use client";
import Link from "next/link";
import { signOut } from "next-auth/react";
import { Crown, FileText, LogOut, Settings, ShieldCheck, Sparkles } from "lucide-react";
import type { Tier } from "./useBilling";
import StudioThemePicker from "@/components/StudioThemePicker";

/** The menu above the profile button at the bottom of the sidebar. */
export default function ProfileMenu({
  pos,
  label,
  tier,
  tokenBalance,
  maxTokens,
  isAdmin,
  onClose,
  onProfile,
  onPricing,
}: {
  pos: { left: number; bottom: number };
  label: string;
  tier: Tier;
  tokenBalance: number;
  maxTokens: number;
  isAdmin: boolean;
  onClose: () => void;
  onProfile: () => void;
  onPricing: () => void;
}) {
  return (
      <>
        <button
          aria-label="Close menu"
          className="fixed inset-0 z-40 cursor-default"
          onClick={onClose}
        />
        <div
          role="menu"
          style={{ left: pos.left, bottom: pos.bottom }}
          className="fixed z-50 w-72 rounded-2xl bg-raised border border-slate-800 p-2"
        >
          <div className="px-3 pt-2 pb-2.5">
            <p className="text-xs text-slate-400 truncate">{label}</p>
            <p className="mt-1 text-[11px] text-slate-500 flex items-center gap-1.5">
              <Sparkles className="w-3 h-3 text-brand-400" />
              {tier === "FREE" ? "Free Plan" : `${tier} Plan`} · {tokenBalance} / {maxTokens} tokens left
            </p>
          </div>

          <button
            role="menuitem"
            onClick={onProfile}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition"
          >
            <Settings className="w-4 h-4 text-slate-400" /> Profile settings
          </button>
          <Link
            role="menuitem"
            href="/terms"
            target="_blank"
            onClick={onClose}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition"
          >
            <FileText className="w-4 h-4 text-slate-400" /> Terms &amp; Conditions
          </Link>
          <Link
            role="menuitem"
            href="/account/privacy"
            onClick={onClose}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition"
          >
            <ShieldCheck className="w-4 h-4 text-slate-400" /> Privacy &amp; data
          </Link>
          <Link
            role="menuitem"
            href="/request"
            onClick={onClose}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition"
          >
            <FileText className="w-4 h-4 text-slate-400" /> Request access or tokens
          </Link>
          {isAdmin && (
            <Link
              role="menuitem"
              href="/admin"
              onClick={onClose}
              className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-brand-200 hover:bg-slate-800/70 transition"
            >
              <ShieldCheck className="w-4 h-4 text-brand-400" /> Admin dashboard
            </Link>
          )}

          <div className="my-1.5 border-t border-slate-800" />

          {/* the studio's colours (lib/studio-themes.ts): saved in this browser */}
          <div className="px-3 pt-1 pb-2">
            <p className="mb-1.5 text-[11px] text-slate-500">Studio theme</p>
            <StudioThemePicker />
          </div>

          <div className="my-1.5 border-t border-slate-800" />

          <button
            role="menuitem"
            onClick={onPricing}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition"
          >
            <Crown className="w-4 h-4 text-brand-400" />
            {tier === "FREE" ? "Upgrade plan" : "Buy extra tokens"}
          </button>

          <div className="my-1.5 border-t border-slate-800" />

          <button
            role="menuitem"
            onClick={() => signOut({ callbackUrl: "/" })}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800/70 transition"
          >
            <LogOut className="w-4 h-4 text-slate-400" /> Log out
          </button>
        </div>
      </>
  );
}
