// Signature checks for payments. Written by Build_Core, not by the AI: a payment is only ever marked as paid after one of these
// checks passed. Pure functions (no database), so they are easy to test.
import { createHmac, timingSafeEqual } from "crypto";

function sameHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

const hmacHex = (secret: string, data: string) => createHmac("sha256", secret).update(data, "utf8").digest("hex");

/** Razorpay Checkout success: the browser receives order_id, payment_id and a signature of "order_id|payment_id". */
export function razorpayPaymentSignatureOk(orderId: string, paymentId: string, signature: string, keySecret: string): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  return sameHex(hmacHex(keySecret, orderId + "|" + paymentId), signature);
}

/** Razorpay webhook: X-Razorpay-Signature is the HMAC of the RAW request body with the webhook secret. */
export function razorpayWebhookSignatureOk(rawBody: string, signature: string | null, webhookSecret: string): boolean {
  if (!signature || !webhookSecret) return false;
  return sameHex(hmacHex(webhookSecret, rawBody), signature);
}

/**
 * Stripe webhook: header "t=<unix>,v1=<hex>[,v1=<hex>...]". The signed text is "<t>.<raw body>". Old timestamps are refused
 * (replay of a captured request), with a tolerance of `toleranceSec` (Stripe's default: 300 s).
 */
export function stripeWebhookSignatureOk(rawBody: string, header: string | null, webhookSecret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): boolean {
  if (!header || !webhookSecret) return false;
  let t = "";
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") v1.push(v);
  }
  if (!/^\d{1,12}$/.test(t) || !v1.length) return false;
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const expected = hmacHex(webhookSecret, t + "." + rawBody);
  return v1.some((sig) => sameHex(expected, sig));
}
