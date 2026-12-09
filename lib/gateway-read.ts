import "server-only";
import { db } from "@/lib/db";
import { TOKEN_RE } from "@/lib/gateway-validate";
import { gatewayLimits, json, sha256 } from "@/lib/gateway";

export async function authorizeGatewayRead(req: Request) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
  if (!m || !TOKEN_RE.test(m[1])) return json({ error: "Missing or invalid gateway token." }, 401);
  const row = await db.gatewayToken.findUnique({ where: { tokenHash: sha256(m[1]) } });
  if (!row || row.revokedAt) return json({ error: "This gateway token is not valid." }, 401);
  const l = gatewayLimits();
  return json({
    expiresAt: row.expiresAt.toISOString(),
    expired: row.expiresAt.getTime() <= Date.now(),
    ai: { used: row.aiUsed, limit: l.ai },
    email: { used: row.emailUsed, limit: l.email },
    payments: { used: row.paymentsUsed, limit: l.payments },
  });
}
