import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/session";
import { clientIp, rateLimit, tooMany } from "@/lib/security";
import { confirmPayment } from "@/lib/payments";

// The customer came back from the payment page: ask the provider directly whether they paid (the webhook may be late or not set
// up yet). Written by Build_Core, not by the AI.
const Body = z.object({ paymentId: z.string().min(1).max(64) }).strict();

export async function POST(req: Request) {
  try {
    const rl = rateLimit("pay-confirm:" + clientIp(req), 30, 10 * 60 * 1000);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    const user = await getCurrentUser(req);
    const status = await confirmPayment(parsed.data.paymentId, user?.id ?? null);
    if (!status) return NextResponse.json({ error: "Payment not found." }, { status: 404 });
    return NextResponse.json({ status });
  } catch (e) {
    console.error("PAYMENT CONFIRM ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
