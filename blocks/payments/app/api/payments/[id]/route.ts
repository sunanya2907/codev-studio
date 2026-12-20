import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { paymentFor } from "@/lib/payments";

// The status of one payment, for the person who made it. Written by Build_Core, not by the AI.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await getCurrentUser(req);
    const payment = await paymentFor(id, user?.id ?? null);
    if (!payment) return NextResponse.json({ error: "Payment not found." }, { status: 404 });
    return NextResponse.json({ payment }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("PAYMENT STATUS ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
