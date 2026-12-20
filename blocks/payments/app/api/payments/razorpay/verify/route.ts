import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIp, rateLimit, tooMany } from "@/lib/security";
import { markPaid } from "@/lib/payments";
import { razorpayPaymentSignatureOk } from "@/lib/payment-signatures";

// The browser reports a finished Razorpay Checkout. Only a valid signature (made with the key secret, which only the server
// and Razorpay know) marks the payment as paid. Written by Build_Core, not by the AI.
const Body = z
  .object({
    paymentId: z.string().min(1).max(64),
    razorpay_order_id: z.string().min(1).max(64),
    razorpay_payment_id: z.string().min(1).max(64),
    razorpay_signature: z.string().min(1).max(256),
  })
  .strict();

export async function POST(req: Request) {
  try {
    const rl = rateLimit("pay-verify:" + clientIp(req), 30, 10 * 60 * 1000);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!secret) return NextResponse.json({ error: "Online payment is not set up." }, { status: 503 });
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    const b = parsed.data;
    const user = await getCurrentUser(req);
    const p = await (db as any).payment.findUnique({ where: { id: b.paymentId } });
    if (!p || p.provider !== "razorpay" || p.providerRef !== b.razorpay_order_id || (p.userId && p.userId !== user?.id)) {
      return NextResponse.json({ error: "Payment not found." }, { status: 404 });
    }
    if (!razorpayPaymentSignatureOk(b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature, secret)) {
      return NextResponse.json({ error: "The payment could not be verified." }, { status: 400 });
    }
    const r = await markPaid({ provider: "razorpay", providerRef: p.providerRef, providerPaymentId: b.razorpay_payment_id });
    return NextResponse.json({ status: r === "mismatch" ? "REVIEW" : "PAID" });
  } catch (e) {
    console.error("PAYMENT VERIFY ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
