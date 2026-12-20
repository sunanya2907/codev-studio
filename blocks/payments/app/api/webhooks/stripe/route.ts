import { NextResponse } from "next/server";
import { markFailed, markPaid } from "@/lib/payments";
import { stripeWebhookSignatureOk } from "@/lib/payment-signatures";

// Stripe tells this site about payments (Dashboard -> Developers -> Webhooks: this URL, events checkout.session.completed,
// checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, checkout.session.expired; put the signing
// secret in STRIPE_WEBHOOK_SECRET). Only signed, recent requests are believed. Written by Build_Core, not by the AI.
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook not configured." }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 1_000_000) return NextResponse.json({ error: "Too large." }, { status: 413 });
  if (!stripeWebhookSignatureOk(raw, req.headers.get("stripe-signature"), secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }
  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  }
  try {
    const s = event?.data?.object;
    const id = typeof s?.id === "string" ? s.id : "";
    switch (event?.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        if (s?.payment_status === "paid") await markPaid({ provider: "stripe", providerRef: id, providerPaymentId: typeof s.payment_intent === "string" ? s.payment_intent : null, amount: s.amount_total ?? null, currency: s.currency ?? null });
        break;
      case "checkout.session.async_payment_failed":
      case "checkout.session.expired":
        await markFailed("stripe", id);
        break;
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("STRIPE WEBHOOK ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 }); // Stripe retries later
  }
}
