"use client";
// Pay button for a payment started on the server (startPayment in lib/payments.ts). Written by Build_Core, not by the AI.
//   <PayButton payment={data.payment} onPaid={() => router.push("/orders/" + id)} />
import { useState } from "react";
import { openPayment, type PaymentStart } from "@/lib/pay-client";

type Props = {
  payment: PaymentStart | null | undefined;
  label?: string;
  className?: string;
  onPaid?: (paymentId: string) => void;
};

const money = (minor: number, currency: string) => {
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : undefined, { style: "currency", currency }).format(minor / 100);
  } catch {
    return (minor / 100).toFixed(2) + " " + currency;
  }
};

export default function PayButton({ payment, label, className, onPaid }: Props) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "error" | "info"; text: string } | null>(null);

  if (!payment) {
    return <p className="text-sm text-gray-600">Online payment is not set up yet. You can pay on delivery or at the counter.</p>;
  }
  if (payment.kind === "paid") {
    return (
      <p className="inline-flex items-center gap-2 rounded-full bg-green-50 px-3 py-1 text-sm font-medium text-green-700" data-payment-status="PAID">
        Paid
      </p>
    );
  }

  const start = async () => {
    setBusy(true);
    setNote(null);
    const result = await openPayment(payment);
    if (result === "redirected") return; // the browser is on its way to the payment page
    setBusy(false);
    if (result === "paid") {
      setNote({ tone: "ok", text: "Payment received. Thank you!" });
      onPaid?.(payment.paymentId);
    } else if (result === "dismissed") setNote({ tone: "info", text: "Payment cancelled. You can try again." });
    else setNote({ tone: "error", text: "The payment did not go through. No money was taken. Please try again." });
  };

  const amount = payment.kind === "razorpay" ? " " + money(payment.amount, payment.currency) : "";
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={start}
        disabled={busy}
        data-pay-button
        className={className ?? "inline-flex min-h-11 items-center justify-center rounded-lg bg-black px-5 py-2 text-base font-semibold text-white disabled:opacity-60"}
      >
        {busy ? "Opening payment…" : (label ?? "Pay now") + amount}
      </button>
      {payment.testMode && (
        <p className="text-xs text-amber-700">Test mode: no real money is charged.{payment.kind === "redirect" ? " Use card 4242 4242 4242 4242, any future date, any CVC." : ""}</p>
      )}
      {note && (
        <p role={note.tone === "error" ? "alert" : "status"} className={"text-sm " + (note.tone === "ok" ? "text-green-700" : note.tone === "error" ? "text-red-700" : "text-gray-700")}>
          {note.text}
        </p>
      )}
    </div>
  );
}
