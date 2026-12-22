"use client";
import { Check, Coins, Crown, Plus, X } from "lucide-react";
import PaymentMethodToggle from "@/components/PaymentMethodToggle";
import { PLAN_DETAILS } from "@/lib/plan-details";
import { TOKEN_PRICE_CENTS, TOKEN_PRICE_LABEL, usd, type PaymentProvider } from "@/lib/plans";
import type { Tier } from "./useBilling";

/** Plans and extra tokens (opened from the sidebar, a locked agent, GitHub push, deploy or voice). */
export default function PricingModal({
  tier,
  provider,
  onProvider,
  billingLoading,
  extraTokensCount,
  onExtraTokensCount,
  onSelectPlan,
  onBuyTokens,
  onManage,
  onClose,
}: {
  tier: Tier;
  provider: PaymentProvider;
  onProvider: (p: PaymentProvider) => void;
  billingLoading: string | null; // the plan id, "TOPUP" or "PORTAL" while that checkout is opening
  extraTokensCount: number;
  onExtraTokensCount: (n: number) => void;
  onSelectPlan: (plan: string) => void;
  onBuyTokens: (count: number) => void;
  onManage: () => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-[#0D1714] border border-slate-800 rounded-3xl max-w-5xl w-full p-6 md:p-8 shadow-2xl relative my-auto">
        <div className="flex items-center justify-between pb-4 mb-6 border-b border-slate-800">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <Crown className="w-3.5 h-3.5" /> Build_Core Plans & Token Billing
            </span>
            <h3 className="text-2xl font-extrabold text-white mt-1">
              Unlock All 5 AI Agents or Top Up Extra Tokens ({TOKEN_PRICE_LABEL})
            </h3>
          </div>
          {tier !== "FREE" && (
            <button
              onClick={onManage}
              disabled={billingLoading === "PORTAL"}
              className="mr-3 px-3 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 disabled:opacity-50"
            >
              {billingLoading === "PORTAL" ? "Opening..." : "Manage subscription"}
            </button>
          )}
          <button
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <PaymentMethodToggle value={provider} onChange={onProvider} />

        {/* 4 Plans Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {PLAN_DETAILS.map((plan) => {
            const isCurrent = tier === plan.id;
            const isPopular = plan.id === "STANDARD" || plan.id === "PRO";
            return (
              <div
                key={plan.id}
                className={`rounded-2xl p-5 flex flex-col justify-between border transition ${
                  plan.id === "PRO"
                    ? "bg-gradient-to-b from-emerald-950/50 to-slate-900 border-emerald-500 shadow-lg shadow-emerald-500/10"
                    : plan.id === "STANDARD"
                    ? "bg-slate-900/90 border-emerald-500/50"
                    : "bg-slate-900/50 border-slate-800"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-bold text-base text-white">
                      {plan.name}
                    </h4>
                    {isPopular && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                        {plan.id === "STANDARD" ? "Best Value" : "Popular"}
                      </span>
                    )}
                  </div>

                  <div className="my-3">
                    <span className="text-3xl font-extrabold text-white">
                      {plan.price}
                    </span>
                    <span className="text-xs text-slate-400 ml-1">
                      {plan.period}
                    </span>
                  </div>

                  <div className="inline-block px-2.5 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-bold mb-3">
                    {plan.badge}
                  </div>

                  <p className="text-xs text-slate-400 mb-4">{plan.desc}</p>

                  <ul className="space-y-2 text-xs text-slate-200 mb-6">
                    {plan.features.map((f, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  onClick={() => onSelectPlan(plan.id)}
                  disabled={isCurrent || billingLoading === plan.id}
                  className={`w-full py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition ${
                    isCurrent
                      ? "bg-slate-800 text-slate-400 cursor-default"
                      : plan.id === "STANDARD"
                      ? "bg-gradient-to-r from-emerald-400 to-lime-400 text-slate-950 hover:brightness-110"
                      : "bg-gradient-to-r from-emerald-500 to-lime-400 text-emerald-950 hover:brightness-110"
                  }`}
                >
                  {billingLoading === plan.id
                    ? "Activating..."
                    : isCurrent
                    ? "Active Plan"
                    : `Select ${plan.name}`}
                </button>
              </div>
            );
          })}
        </div>

        {/* Extra Token Instant Top-Up Bar */}
        <div className="rounded-2xl bg-[#08100D] border border-emerald-500/40 p-5 flex flex-col md:flex-row items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
              <Coins className="w-4 h-4" />
              <span>Need More Tokens This Month? Buy Extra Tokens for {TOKEN_PRICE_LABEL} Each</span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Finished your monthly plan tokens early? Top up extra tokens instantly at <strong>{TOKEN_PRICE_LABEL} per token</strong> without changing your subscription.
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="flex items-center bg-slate-900 border border-slate-700 rounded-xl px-3 py-2">
              <input
                type="number"
                min={1}
                max={500}
                value={extraTokensCount}
                onChange={(e) =>
                  onExtraTokensCount(Math.max(1, Number(e.target.value)))
                }
                className="w-14 bg-transparent text-center font-bold text-sm text-white focus:outline-none"
              />
              <span className="text-xs text-slate-400 ml-1">Tokens</span>
            </div>

            <button
              onClick={() => onBuyTokens(extraTokensCount)}
              disabled={billingLoading === "TOPUP"}
              className="px-5 py-2.5 rounded-xl font-extrabold text-xs uppercase tracking-wider text-slate-950 bg-gradient-to-r from-emerald-400 to-lime-300 hover:brightness-110 flex items-center gap-1.5 shadow-lg shadow-emerald-500/20 transition"
            >
              <Plus className="w-4 h-4" />
              {billingLoading === "TOPUP"
                ? "Adding..."
                : `Buy for ${usd(extraTokensCount * TOKEN_PRICE_CENTS)}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
