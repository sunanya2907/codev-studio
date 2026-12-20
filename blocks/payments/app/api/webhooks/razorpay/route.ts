import { NextResponse } from "next/server";
import { markFailed, markPaid } from "@/lib/payments";
import { razorpayWebhookSignatureOk } from "@/lib/payment-signatures";

// Razorpay tells this site about payments (Dashboard -> Webhooks: this URL, events payment.captured, order.paid, payment.failed,
// and a secret that you also put in RAZORPAY_WEBHOOK_SECRET). Only requests signed with that secret are believed.
// Repeated deliveries are harmless: a payment is marked PAID only once. Written by Build_Core, not by the AI.
export async function POST(req: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook not configured." }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 1_000_000) return NextResponse.json({ error: "Too large." }, { status: 413 });
  if (!razorpayWebhookSignatureOk(raw, req.headers.get("x-razorpay-signature"), secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }
  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  }
  try {
    const pay = event?.payload?.payment?.entity;
    const order = event?.payload?.order?.entity;
    if (event?.event === "payment.captured" || event?.event === "order.paid") {
      const orderId = pay?.order_id || order?.id;
      if (typeof orderId === "string") {
        await markPaid({ provider: "razorpay", providerRef: orderId, providerPaymentId: typeof pay?.id === "string" ? pay.id : null, amount: pay?.amount ?? order?.amount_paid ?? null, currency: pay?.currency ?? order?.currency ?? null });
      }
    } else if (event?.event === "payment.failed" && typeof pay?.order_id === "string") {
      await markFailed("razorpay", pay.order_id);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("RAZORPAY WEBHOOK ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 }); // Razorpay retries later
  }
}
