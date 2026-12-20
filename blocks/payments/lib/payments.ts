// Online payments for this site: Razorpay or Stripe with your own keys, or the Build_Core trial gateway (Stripe TEST mode).
// Written by Build_Core, not by the AI. The rules that keep money safe live here:
//   - the amount always comes from your database (the caller passes what it computed on the server), never from the browser;
//   - a payment is marked PAID only after a check with the provider: a verified signature (Razorpay), a verified webhook
//     (Razorpay, Stripe) or a direct question to the provider's API (confirmPayment). Never because the browser says so;
//   - marking PAID happens once (repeated webhooks and double clicks do nothing), and the amount and currency the provider
//     reports must match what was asked for;
//   - when a payment is PAID, onPaymentPaid() in lib/payment-hooks.ts updates your own record (an order, a booking ...).
import { db } from "@/lib/db";
import { createCheckoutSession, gatewayConfigured, isCheckoutPaid } from "@/lib/gateway";
import { onPaymentPaid } from "@/lib/payment-hooks";
import type { PaymentStart } from "@/lib/payment-types";

export type { PaymentStart, PaymentStatus } from "@/lib/payment-types";
export type PaymentProvider = "razorpay" | "stripe" | "gateway";

type PaymentRow = {
  id: string;
  userId: string | null;
  reference: string;
  provider: string;
  providerRef: string;
  amount: number;
  currency: string;
  status: string;
  paidAt: Date | null;
  providerPaymentId: string | null;
};

const RAZORPAY_API = "https://api.razorpay.com/v1";
const STRIPE_API = "https://api.stripe.com/v1";

/** Which provider takes payments now: PAYMENT_PROVIDER decides when set; otherwise Razorpay keys, then Stripe, then the trial. */
export function paymentProvider(): PaymentProvider | null {
  const want = (process.env.PAYMENT_PROVIDER || "").trim().toLowerCase();
  const razorpay = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
  const stripe = !!process.env.STRIPE_SECRET_KEY;
  if (want === "razorpay") return razorpay ? "razorpay" : null;
  if (want === "stripe") return stripe ? "stripe" : null;
  if (razorpay) return "razorpay";
  if (stripe) return "stripe";
  if (gatewayConfigured()) return "gateway";
  return null;
}

/** The public address of this site, for the pages a provider sends the customer back to. */
export function siteOrigin(req: Request): string {
  const env = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^\s/]+$/.test(env)) return env;
  return new URL(req.url).origin;
}

export type StartPaymentInput = {
  /** What is paid, as "<kind>:<id>", e.g. "order:clx123". onPaymentPaid() receives it back. */
  reference: string;
  /** Integer, smallest currency unit (paise, cents), computed on the server from your database. */
  amount: number;
  /** "INR", "USD" ... */
  currency: string;
  description: string;
  userId?: string | null;
  customer?: { name?: string | null; email?: string | null; phone?: string | null };
  /** Site origin (use siteOrigin(req)) and the page of this site to come back to, e.g. "/orders/clx123". */
  origin: string;
  returnPath: string;
};

export class PaymentInputError extends Error {}

function check(input: StartPaymentInput) {
  if (!/^[A-Za-z0-9][A-Za-z0-9:_-]{0,119}$/.test(input.reference)) throw new PaymentInputError("reference must look like order:<id>");
  if (!Number.isSafeInteger(input.amount) || input.amount < 100 || input.amount > 100_000_000_00) throw new PaymentInputError("amount must be an integer in the smallest unit (at least 100)");
  if (!/^[A-Za-z]{3}$/.test(input.currency)) throw new PaymentInputError("currency must be a 3-letter code such as INR");
  if (!input.returnPath.startsWith("/") || input.returnPath.startsWith("//") || /[\r\n\\]/.test(input.returnPath)) throw new PaymentInputError("returnPath must be a path on this site");
  if (!/^https?:\/\/[^\s/]+$/.test(input.origin)) throw new PaymentInputError("origin must be the site's origin, e.g. https://shop.example");
}

const withParams = (url: string, params: string) => url + (url.includes("?") ? "&" : "?") + params;
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const basic = () => "Basic " + Buffer.from(process.env.RAZORPAY_KEY_ID + ":" + process.env.RAZORPAY_KEY_SECRET).toString("base64");

async function call(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20000), cache: "no-store" });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, data: {} };
  }
}

/**
 * Starts a payment and returns what the browser needs (pass it to <PayButton payment={...} />). Returns null when no payment
 * provider is set up (show "pay on delivery" or similar) or when the provider refused. A reference that is already paid gives
 * { kind: "paid" } instead of charging twice.
 */
export async function startPayment(input: StartPaymentInput): Promise<PaymentStart | null> {
  check(input);
  const provider = paymentProvider();
  if (!provider) return null;
  const currency = input.currency.toUpperCase();
  const paid = await (db as any).payment.findFirst({ where: { reference: input.reference, status: "PAID" }, select: { id: true } });
  if (paid) return { kind: "paid", paymentId: paid.id };
  const description = short(input.description.replace(/\s+/g, " ").trim() || "Payment", 200);
  const base = { userId: input.userId ?? null, reference: input.reference, provider, amount: input.amount, currency, status: "CREATED" };

  if (provider === "razorpay") {
    const r = await call(RAZORPAY_API + "/orders", {
      method: "POST",
      headers: { Authorization: basic(), "Content-Type": "application/json" },
      body: JSON.stringify({ amount: input.amount, currency, receipt: input.reference.slice(0, 40), notes: { reference: input.reference } }),
    });
    if (!r.ok || typeof r.data?.id !== "string") {
      console.error("PAYMENT: Razorpay refused to create an order (HTTP " + r.status + ")", r.data?.error?.description ?? "");
      return null;
    }
    const row: PaymentRow = await (db as any).payment.create({ data: { ...base, providerRef: r.data.id } });
    const keyId = String(process.env.RAZORPAY_KEY_ID);
    return {
      kind: "razorpay",
      paymentId: row.id,
      keyId,
      orderId: r.data.id,
      amount: input.amount,
      currency,
      name: short(process.env.NEXT_PUBLIC_SITE_NAME || "Payment", 60),
      description,
      prefill: { name: input.customer?.name ?? undefined, email: input.customer?.email ?? undefined, contact: input.customer?.phone ?? undefined },
      testMode: keyId.startsWith("rzp_test_"),
    };
  }

  // Stripe and the trial gateway send the customer to a payment page and back. The row comes first, so that the address the
  // customer returns to can name it; until the provider answers, its providerRef is a placeholder.
  const row: PaymentRow = await (db as any).payment.create({ data: { ...base, providerRef: "pending:" + crypto.randomUUID() } });
  const back = input.origin + input.returnPath;
  const successUrl = withParams(back, "payment=" + row.id + "&session_id={CHECKOUT_SESSION_ID}");
  const cancelUrl = withParams(back, "payment=" + row.id + "&cancelled=1");
  let session: { id: string; url: string; testMode: boolean } | null = null;
  if (provider === "stripe") {
    const f = new URLSearchParams();
    f.set("mode", "payment");
    f.set("success_url", successUrl);
    f.set("cancel_url", cancelUrl);
    f.set("client_reference_id", row.id);
    f.set("metadata[payment_id]", row.id);
    f.set("metadata[reference]", input.reference);
    f.set("line_items[0][quantity]", "1");
    f.set("line_items[0][price_data][currency]", currency.toLowerCase());
    f.set("line_items[0][price_data][unit_amount]", String(input.amount));
    f.set("line_items[0][price_data][product_data][name]", description);
    if (input.customer?.email) f.set("customer_email", input.customer.email);
    const sk = String(process.env.STRIPE_SECRET_KEY);
    const r = await call(STRIPE_API + "/checkout/sessions", { method: "POST", headers: { Authorization: "Bearer " + sk, "Content-Type": "application/x-www-form-urlencoded" }, body: f });
    if (r.ok && typeof r.data?.id === "string" && typeof r.data?.url === "string") session = { id: r.data.id, url: r.data.url, testMode: sk.startsWith("sk_test_") };
    else console.error("PAYMENT: Stripe refused to create a checkout session (HTTP " + r.status + ")", r.data?.error?.message ?? "");
  } else {
    session = await createCheckoutSession({ items: [{ name: description, unitAmount: input.amount, quantity: 1 }], currency: currency.toLowerCase(), successUrl, cancelUrl, reference: row.id });
  }
  if (!session) {
    await (db as any).payment.updateMany({ where: { id: row.id, status: "CREATED" }, data: { status: "FAILED" } });
    return null;
  }
  await (db as any).payment.updateMany({ where: { id: row.id }, data: { providerRef: session.id } });
  return { kind: "redirect", paymentId: row.id, url: session.url, testMode: session.testMode };
}

export type MarkResult = "paid" | "already" | "mismatch" | "unknown";

/**
 * Marks a payment PAID once, after a provider check passed. `amount`/`currency`, when the provider reports them, must match
 * what was asked for (otherwise nothing changes and the case is logged for the owner). Calls onPaymentPaid() once.
 */
export async function markPaid(input: { provider: PaymentProvider; providerRef: string; providerPaymentId?: string | null; amount?: number | null; currency?: string | null }): Promise<MarkResult> {
  if (!input.providerRef) return "unknown";
  const p: PaymentRow | null = await (db as any).payment.findUnique({ where: { providerRef: input.providerRef } });
  if (!p || p.provider !== input.provider) return "unknown";
  if (p.status === "PAID") return "already";
  const amountWrong = input.amount !== undefined && input.amount !== null && Number(input.amount) !== p.amount;
  const currencyWrong = !!input.currency && String(input.currency).toUpperCase() !== p.currency;
  if (amountWrong || currencyWrong) {
    console.error("PAYMENT MISMATCH: payment " + p.id + " expected " + p.amount + " " + p.currency + ", the provider reported " + input.amount + " " + input.currency + ". Not marked as paid: check it in the provider's dashboard.");
    return "mismatch";
  }
  const r = await (db as any).payment.updateMany({ where: { id: p.id, status: { not: "PAID" } }, data: { status: "PAID", paidAt: new Date(), providerPaymentId: input.providerPaymentId ?? null } });
  if (r.count !== 1) return "already";
  try {
    await onPaymentPaid({ id: p.id, reference: p.reference, amount: p.amount, currency: p.currency, userId: p.userId, provider: p.provider });
  } catch (e) {
    console.error("PAYMENT HOOK ERROR: payment " + p.id + " is PAID, but onPaymentPaid failed. Fix the record by hand.", e);
  }
  return "paid";
}

/** A payment the provider reported as failed or expired: only a payment that is still CREATED changes. */
export async function markFailed(provider: PaymentProvider, providerRef: string): Promise<void> {
  if (!providerRef) return;
  await (db as any).payment.updateMany({ where: { provider, providerRef, status: "CREATED" }, data: { status: "FAILED" } });
}

/**
 * Asks the provider whether a payment was made (used when the customer comes back, in case the webhook is late or not set up).
 * `userId` must own the payment (when the payment has an owner). Returns the payment's status afterwards, or null if unknown.
 */
export async function confirmPayment(paymentId: string, userId: string | null): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(paymentId)) return null;
  const p: PaymentRow | null = await (db as any).payment.findUnique({ where: { id: paymentId } });
  if (!p || (p.userId && p.userId !== userId)) return null;
  if (p.status === "PAID" || p.providerRef.startsWith("pending:")) return p.status;
  if (p.provider === "stripe" && process.env.STRIPE_SECRET_KEY) {
    const r = await call(STRIPE_API + "/checkout/sessions/" + encodeURIComponent(p.providerRef), { headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY } });
    if (r.ok && r.data?.payment_status === "paid") await markPaid({ provider: "stripe", providerRef: p.providerRef, providerPaymentId: r.data.payment_intent ?? null, amount: r.data.amount_total, currency: r.data.currency });
  } else if (p.provider === "razorpay" && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
    const r = await call(RAZORPAY_API + "/orders/" + encodeURIComponent(p.providerRef), { headers: { Authorization: basic() } });
    if (r.ok && r.data?.status === "paid") await markPaid({ provider: "razorpay", providerRef: p.providerRef, amount: r.data.amount_paid, currency: r.data.currency });
  } else if (p.provider === "gateway") {
    if (await isCheckoutPaid(p.providerRef)) await markPaid({ provider: "gateway", providerRef: p.providerRef });
  }
  const after = await (db as any).payment.findUnique({ where: { id: p.id }, select: { status: true } });
  return after?.status ?? null;
}

/** A payment as the owner of it may see it. */
export async function paymentFor(paymentId: string, userId: string | null) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(paymentId)) return null;
  const p: PaymentRow | null = await (db as any).payment.findUnique({ where: { id: paymentId } });
  if (!p || (p.userId && p.userId !== userId)) return null;
  return { id: p.id, reference: p.reference, amount: p.amount, currency: p.currency, status: p.status, provider: p.provider, paidAt: p.paidAt };
}
