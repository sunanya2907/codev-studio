// What the server hands to the browser to start a payment. Shared by lib/payments.ts (server) and components/PayButton.tsx.
// No secrets in here: the Razorpay key id is public by design, the key secret never leaves the server.
export type PaymentStart =
  | {
      kind: "razorpay";
      paymentId: string;
      keyId: string;
      orderId: string;
      amount: number; // smallest currency unit (paise)
      currency: string;
      name: string;
      description: string;
      prefill: { name?: string; email?: string; contact?: string };
      testMode: boolean;
    }
  | { kind: "redirect"; paymentId: string; url: string; testMode: boolean }
  | { kind: "paid"; paymentId: string };

export type PaymentStatus = "CREATED" | "PAID" | "FAILED" | "REFUNDED";
