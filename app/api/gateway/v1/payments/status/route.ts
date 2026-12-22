import { burstOk, json, readJson, sha256 } from "@/lib/gateway";
import { db } from "@/lib/db";
import { TOKEN_RE } from "@/lib/gateway-validate";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

// POST { id } -> { paid }. Only sessions that THIS token created can be asked about (metadata check). No quota used.
export async function POST(req: Request) {
  const key = process.env.GATEWAY_STRIPE_TEST_KEY?.trim();
  if (!key || !key.startsWith("sk_test_")) return json({ error: "Trial payments is not available right now." }, 503);
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
  if (!m || !TOKEN_RE.test(m[1])) return json({ error: "Missing or invalid gateway token." }, 401);
  const row = await db.gatewayToken.findUnique({
    where: { tokenHash: sha256(m[1]) },
    select: { id: true, revokedAt: true, expiresAt: true, userId: true },
  });
  if (!row || row.revokedAt) return json({ error: "This gateway token is not valid." }, 401);
  // same rules as every other gateway call (lib/gateway.ts authorizeGateway), only without using quota
  if (row.expiresAt.getTime() <= Date.now()) return json({ error: "This trial token has expired." }, 401);
  if (!burstOk(row.id)) return json({ error: "Too many requests. Slow down." }, 429);
  const owner = await db.user.findUnique({ where: { id: row.userId }, select: { blockedAt: true } });
  if (!owner || owner.blockedAt) return json({ error: "The owner of this trial token cannot use the gateway." }, 403);
  const body = (await readJson(req)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" && /^cs_(test_)?[A-Za-z0-9]{10,200}$/.test(body.id) ? body.id : "";
  if (!id) return json({ error: "id is required." }, 400);
  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions/" + id, {
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(20_000),
    });
    const s = (await r.json().catch(() => ({}))) as { payment_status?: string; amount_total?: number; metadata?: Record<string, string> };
    if (!r.ok || s.metadata?.bcg_token !== row.id) return json({ error: "Session not found." }, 404);
    return json({ paid: s.payment_status === "paid", amountTotal: s.amount_total ?? 0 });
  } catch {
    return json({ error: "The payment service is busy. Try again in a moment." }, 503);
  }
}
