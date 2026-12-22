import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/body-limit";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { reportError } from "@/lib/debug-agent";
import { buildTrialEnv, gatewayLimits, issueTrialToken, publicOrigin } from "@/lib/gateway";

export const dynamic = "force-dynamic";

/**
 * Called by "Export ZIP": creates a short-lived trial token for ONE build and returns the .env text that holds it.
 * The earlier token of the same build is revoked. Paid plans only (the export itself is paid).
 */
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    const userId = session.user.id;
    const lim = await rateLimit(`export:user:${userId}`, LIMITS.exportPerUser);
    if (!lim.ok) return tooManyRequests(lim);
    const body = (await readJsonBody(req).catch(() => null)) as { historyId?: unknown } | null;
    const historyId = typeof body?.historyId === "string" ? body.historyId : "";
    if (!historyId) return NextResponse.json({ error: "Missing build id." }, { status: 400 });

    const [user, row] = await Promise.all([
      db.user.findUnique({ where: { id: userId }, select: { tier: true, blockedAt: true } }),
      db.generationHistory.findFirst({ where: { id: historyId, userId }, select: { id: true } }), // ownership check
    ]);
    if (!user || user.blockedAt) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    if (user.tier === "FREE") return NextResponse.json({ error: "Exporting is a paid feature." }, { status: 403 });
    if (!row) return NextResponse.json({ error: "Build not found." }, { status: 404 });

    const issued = await issueTrialToken(userId, historyId);
    if (!issued) return NextResponse.json({ error: "Too many active trial keys. Revoke old exports first." }, { status: 429 });
    const { token, expiresAt } = issued;

    return NextResponse.json(
      { env: buildTrialEnv({ token, origin: publicOrigin(req), expiresAt }), expiresAt: expiresAt.toISOString(), limits: gatewayLimits() },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("GATEWAY ISSUE ERROR:", error);
    void reportError(error, { source: "server", route: "/api/gateway/issue", method: "POST" });
    return NextResponse.json({ error: "Could not create the trial key." }, { status: 500 });
  }
}
