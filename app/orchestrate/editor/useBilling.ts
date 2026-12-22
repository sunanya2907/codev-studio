"use client";
import { useState } from "react";
import { startCheckout, contactForExclusive } from "@/lib/billing-client";
import type { PaymentProvider } from "@/lib/plans";

export type Tier = "FREE" | "STANDARD" | "PRO" | "EXCLUSIVE";

/**
 * The person's plan and tokens as the editor shows them, and the checkout actions (plans, extra tokens, the Stripe portal).
 * The server is the source of truth: this only mirrors /api/billing and waits for the payment webhooks to credit the account.
 */
export function useBilling({ closePricing }: { closePricing: () => void }) {
  const [tier, setTier] = useState<"FREE" | "STANDARD" | "PRO" | "EXCLUSIVE">("FREE");
  const [tokenBalance, setTokenBalance] = useState<number>(3);
  const [billingReady, setBillingReady] = useState(false); // true once the real plan + tokens came from the server
  const [extraTokensCount, setExtraTokensCount] = useState<number>(5);
  const [billingLoading, setBillingLoading] = useState<string | null>(null);
  const [provider, setProvider] = useState<PaymentProvider>("razorpay");

  const fetchBillingStatus = async () => {
    try {
      const res = await fetch("/api/billing", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data.tier) setTier(data.tier);
        if (typeof data.tokenBalance === "number") {
          setTokenBalance(data.tokenBalance);
        }
        setBillingReady(true);
      }
    } catch (e) {}
  };

  // Waits for Stripe's webhook to credit the plan/tokens (usually 1-5 seconds).
  const pollBillingUntilChanged = async (before: { tier: string; tokenBalance: number }) => {
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const res = await fetch("/api/billing");
        if (!res.ok) continue;
        const d = await res.json();
        if (d.tier !== before.tier || d.tokenBalance !== before.tokenBalance) {
          setTier(d.tier);
          setTokenBalance(d.tokenBalance);
          return;
        }
      } catch {}
    }
  };

  // Upgrade Plan Handler (prices come from lib/plans.ts, via Stripe; Exclusive = contact us)
  const handleSelectPlan = async (selectedPlan: string) => {
    if (selectedPlan === "FREE") {
      closePricing();
      return;
    }
    if (selectedPlan === "EXCLUSIVE") {
      contactForExclusive();
      return;
    }
    setBillingLoading(selectedPlan);
    const before = { tier, tokenBalance };
    const result = await startCheckout({ action: "PLAN", plan: selectedPlan }, provider);
    if (result.kind === "demo") {
      setTier(result.tier as typeof tier);
      setTokenBalance(result.tokenBalance);
      closePricing();
    } else if (result.kind === "switched") {
      closePricing();
      await pollBillingUntilChanged(before);
    } else if (result.kind === "error") {
      alert(result.error);
    }
    // "redirect": the browser is already on its way to Stripe.
    setBillingLoading(null);
  };

  // Buy Extra Tokens (price per token from lib/plans.ts, paid through Stripe Checkout)
  const handleBuyExtraTokens = async (countToBuy: number) => {
    setBillingLoading("TOPUP");
    const result = await startCheckout({ action: "TOKENS", tokens: countToBuy }, provider);
    if (result.kind === "demo") {
      setTokenBalance(result.tokenBalance);
      closePricing();
    } else if (result.kind === "error") {
      alert(result.error);
    }
    setBillingLoading(null);
  };

  // Paid users: Stripe's customer portal (cancel, invoices, card).
  const handleManageSubscription = async () => {
    setBillingLoading("PORTAL");
    const result = await startCheckout({ action: "PORTAL" });
    if (result.kind === "error") alert(result.error);
    setBillingLoading(null);
  };

  return {
    tier,
    setTier,
    tokenBalance,
    setTokenBalance,
    billingReady,
    extraTokensCount,
    setExtraTokensCount,
    billingLoading,
    provider,
    setProvider,
    fetchBillingStatus,
    pollBillingUntilChanged,
    handleSelectPlan,
    handleBuyExtraTokens,
    handleManageSubscription,
  };
}
