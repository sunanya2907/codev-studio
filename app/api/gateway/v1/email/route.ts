import { authorizeGateway, json, notConfigured, readJson, refundGateway } from "@/lib/gateway";
import { parseEmailInput } from "@/lib/gateway-validate";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

// POST { to, subject, text }. Trial emails go ONLY to the owner of the Build_Core account, with a "[Build_Core trial]" subject.
export async function POST(req: Request) {
  const key = process.env.GATEWAY_RESEND_API_KEY?.trim();
  const from = process.env.GATEWAY_MAIL_FROM?.trim();
  if (!key || !from) return notConfigured("Trial email");
  const body = await readJson(req);
  const a = await authorizeGateway(req, "email");
  if (!a.ok) return a.res;
  const input = parseEmailInput(body, a.ownerEmail);
  if (!input.ok) {
    await refundGateway(a.tokenId, "email");
    return json({ error: input.error }, input.status);
  }
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [input.to], subject: "[Build_Core trial] " + input.subject, text: input.text }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error("Resend " + r.status);
    return json({ ok: true, delivered: true });
  } catch (e) {
    console.error("GATEWAY EMAIL ERROR:", e);
    await refundGateway(a.tokenId, "email");
    return json({ error: "The email service is busy. Try again in a moment." }, 503);
  }
}
