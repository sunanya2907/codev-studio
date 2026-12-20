// What happens to YOUR records when a payment is PAID. Called once per payment by lib/payments.ts, after the provider check.
// The default handles "order:<id>" (an Order with status PENDING becomes PAID). Write your own version of this file for other
// things people pay for (bookings, courses, memberships ...): keep the function name and make it safe to call twice.
import { db } from "@/lib/db";

export type PaidPayment = { id: string; reference: string; amount: number; currency: string; userId: string | null; provider: string };

export async function onPaymentPaid(p: PaidPayment): Promise<void> {
  const i = p.reference.indexOf(":");
  const kind = i > 0 ? p.reference.slice(0, i) : "";
  const id = i > 0 ? p.reference.slice(i + 1) : "";
  if (kind === "order" && id) {
    const order = (db as any).order;
    if (order?.updateMany) await order.updateMany({ where: { id, status: "PENDING" }, data: { status: "PAID" } });
  }
}
