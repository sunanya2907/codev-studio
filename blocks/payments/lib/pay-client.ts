// Browser helpers for payments. Written by Build_Core, not by the AI.
import type { PaymentStart } from "@/lib/payment-types";

export type { PaymentStart } from "@/lib/payment-types";

async function post(url: string, body: unknown): Promise<{ ok: boolean; data: any }> {
  try {
    const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, data: await r.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: {} };
  }
}

/**
 * Call on the page the customer returns to after Stripe / the trial payment page (the address has ?payment=...). Asks the
 * server to check with the provider, removes the parameters from the address and returns the result. null when there is none.
 */
export async function confirmPaymentFromUrl(): Promise<{ paymentId: string; status: string; cancelled: boolean } | null> {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const paymentId = url.searchParams.get("payment");
  if (!paymentId || !/^[A-Za-z0-9_-]{1,64}$/.test(paymentId)) return null;
  const cancelled = url.searchParams.get("cancelled") === "1";
  for (const k of ["payment", "session_id", "cancelled"]) url.searchParams.delete(k);
  window.history.replaceState(null, "", url.pathname + (url.search ? url.search : "") + url.hash);
  const r = await post("/api/payments/confirm", { paymentId });
  return { paymentId, status: r.ok ? String(r.data?.status ?? "CREATED") : "UNKNOWN", cancelled };
}

/** The current status of a payment of the signed-in customer. */
export async function paymentStatus(paymentId: string): Promise<string | null> {
  try {
    const r = await fetch("/api/payments/" + encodeURIComponent(paymentId), { credentials: "include", cache: "no-store" });
    if (!r.ok) return null;
    return String((await r.json())?.payment?.status ?? "") || null;
  } catch {
    return null;
  }
}

let razorpayScript: Promise<boolean> | null = null;
function loadRazorpay(): Promise<boolean> {
  if ((window as any).Razorpay) return Promise.resolve(true);
  razorpayScript ??= new Promise<boolean>((resolve) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.async = true;
    s.onload = () => resolve(!!(window as any).Razorpay);
    s.onerror = () => {
      razorpayScript = null;
      resolve(false);
    };
    document.head.appendChild(s);
  });
  return razorpayScript;
}

/**
 * Opens the payment: Razorpay's own popup, or the provider's payment page. Resolves "paid" (Razorpay, verified by the server),
 * "redirected" (the browser is leaving), "dismissed" (closed without paying) or "failed".
 */
export async function openPayment(p: PaymentStart): Promise<"paid" | "redirected" | "dismissed" | "failed"> {
  if (p.kind === "paid") return "paid";
  if (p.kind === "redirect") {
    window.location.assign(p.url);
    return "redirected";
  }
  if (!(await loadRazorpay())) return "failed";
  return new Promise((resolve) => {
    const Rzp = (window as any).Razorpay;
    const rzp = new Rzp({
      key: p.keyId,
      amount: p.amount,
      currency: p.currency,
      order_id: p.orderId,
      name: p.name,
      description: p.description,
      prefill: p.prefill,
      handler: async (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        const r = await post("/api/payments/razorpay/verify", { paymentId: p.paymentId, ...resp });
        resolve(r.ok && r.data?.status === "PAID" ? "paid" : "failed");
      },
      modal: { ondismiss: () => resolve("dismissed") },
    });
    rzp.on?.("payment.failed", () => resolve("failed"));
    rzp.open();
  });
}
