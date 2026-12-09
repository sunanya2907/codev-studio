import { authorizeGateway, json, notConfigured, readJson, refundGateway } from "@/lib/gateway";
import { parseCheckoutInput } from "@/lib/gateway-validate";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

// POST { items:[{name,unitAmount,quantity}], currency, successUrl, cancelUrl, reference? } -> { id, url }
// Stripe TEST MODE only (key must start with sk_test_): customers pay with the card 4242 4242 4242 4242, no real money moves.
export async function POST(req: Request) {
  const key = process.env.GATEWAY_STRIPE_TEST_KEY?.trim();
  if (!key || !key.startsWith("sk_test_")) return notConfigured("Trial payments");
  const input = parseCheckoutInput(await readJson(req));
  if (!input.ok) return json({ error: input.error }, input.status);
  const a = await authorizeGateway(req, "payments");
  if (!a.ok) return a.res;
  try {
    const f = new URLSearchParams();
    f.set("mode", "payment");
    f.set("success_url", input.successUrl);
    f.set("cancel_url", input.cancelUrl);
    f.set("metadata[bcg_token]", a.tokenId);
    if (input.reference) f.set("client_reference_id", input.reference);
    input.items.forEach((it, i) => {
      f.set("line_items[" + i + "][quantity]", String(it.quantity));
      f.set("line_items[" + i + "][price_data][currency]", input.currency);
      f.set("line_items[" + i + "][price_data][unit_amount]", String(it.unitAmount));
      f.set("line_items[" + i + "][price_data][product_data][name]", it.name);
    });
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded" },
      body: f,
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await r.json().catch(() => ({}))) as { id?: string; url?: string };
    if (!r.ok || !data.id || !data.url) throw new Error("Stripe " + r.status);
    return json({ id: data.id, url: data.url, testMode: true, testCard: "4242 4242 4242 4242" });
  } catch (e) {
    console.error("GATEWAY CHECKOUT ERROR:", e);
    await refundGateway(a.tokenId, "payments");
    return json({ error: "The payment service is busy. Try again in a moment." }, 503);
  }
}
