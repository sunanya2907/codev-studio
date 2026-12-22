// Single source of truth for plans and token costs.
// (Previously the allowances were duplicated in billing, the editor and the pricing page.)

export type Tier = "FREE" | "STANDARD" | "PRO" | "EXCLUSIVE";

export const TIER_RANK: Record<Tier, number> = {
  FREE: 0,
  STANDARD: 1,
  PRO: 2,
  EXCLUSIVE: 3,
};

/** Tokens a plan includes per billing month. */
export const TIER_TOKENS: Record<Tier, number> = {
  FREE: 5,
  STANDARD: 10,
  PRO: 50,
  EXCLUSIVE: 250,
};

/** A full 5-agent build. */
export const BUILD_COST: number = 5;

/** Advanced build: open website questions (pages, admin/user roles, ...) and a fuller app. */
export const ADVANCED_BUILD_COST: number = 7;
/** An App build (lib/app-mode.ts): the same work shaped as a mobile app. Paid plans only. */
export const APP_BUILD_COST: number = 6;
export const ADVANCED_APP_BUILD_COST: number = 8;
/** Tokens for a build of this kind. */
export const buildCostFor = (kind: "website" | "app", advanced: boolean): number =>
  kind === "app" ? (advanced ? ADVANCED_APP_BUILD_COST : APP_BUILD_COST) : advanced ? ADVANCED_BUILD_COST : BUILD_COST;

/** Re-running a single agent with a custom instruction (one AI call). */
export const CUSTOMIZE_COST: number = 1;

/** Monthly subscription prices in US cents (charged through Stripe Checkout). */
export const PLAN_PRICE_CENTS: Record<"STANDARD" | "PRO", number> = {
  STANDARD: 2500, // $25 for 10 tokens ($2.50 each)
  PRO: 9900, // $99 for 50 tokens (about $1.98 each)
};

/** One extra token. */
export const TOKEN_PRICE_CENTS = 300; // $3 per extra token
export const MAX_TOPUP = 500;

/**
 * Razorpay prices in INR paise (Razorpay's smallest unit). Razorpay is one-time pay:
 * a plan purchase gives PLAN_DURATION_DAYS of access, and the user pays again to renew.
 */
export const PLAN_PRICE_PAISE: Record<"STANDARD" | "PRO", number> = {
  STANDARD: 235614, // Rs 2,356.14  ($25 at 1 USD = 94.2456 INR)
  PRO: 933030, // Rs 9,330.30  ($99 at 1 USD = 94.2456 INR)
};
export const TOKEN_PRICE_PAISE = 28274; // Rs 282.74 per extra token ($3 at 1 USD = 94.2456 INR)
export const PLAN_DURATION_DAYS = 30;

// ---- Voice ($0.50 per minute, paid with tokens) --------------------------------------
/** Voice price in US cents per minute. */
export const VOICE_PRICE_CENTS_PER_MIN = 50;
/** One token ($3) buys this many seconds of voice (360 s = 6 minutes at $0.50/min). */
export const VOICE_SECONDS_PER_TOKEN = Math.round(
  (TOKEN_PRICE_CENTS / VOICE_PRICE_CENTS_PER_MIN) * 60
);
/** Label such as "1 token = 2 minutes", used in the UI. */
export const VOICE_TOKEN_LABEL = `1 token = ${VOICE_SECONDS_PER_TOKEN / 60} min`;
/** Price label such as "$0.50/min". */
export const VOICE_PRICE_LABEL = `$${(VOICE_PRICE_CENTS_PER_MIN / 100).toFixed(2)}/min`;
/** A session may not go silent (no billing tick / turn) for longer than this. */
export const VOICE_MAX_GAP_SECONDS = 45;

export type PaymentProvider = "stripe" | "razorpay";

// ---- Display helpers: every price in the UI and in server messages comes from here ----
export const usd = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
/** Rupees for display: whole rupees without decimals, otherwise always two decimals (Rs 9,330.30, never 9,330.3). */
export const inr = (paise: number) => {
  const whole = paise % 100 === 0;
  return `\u20B9${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};
export const STANDARD_PRICE_LABEL = usd(PLAN_PRICE_CENTS.STANDARD);
export const PRO_PRICE_LABEL = usd(PLAN_PRICE_CENTS.PRO);
export const TOKEN_PRICE_LABEL = usd(TOKEN_PRICE_CENTS);
/** Free plan: 5 tokens = one normal build. */
export const FREE_TRIAL_BUILDS = Math.max(1, Math.floor(TIER_TOKENS.FREE / BUILD_COST));
