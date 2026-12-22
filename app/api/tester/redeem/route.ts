import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { LIMITS, rateLimitAll, clientIpOf, tooManyRequests } from "@/lib/rate-limit";
import { auth } from "@/auth";
import { redeemInvite } from "@/lib/tester";
import { logActivity } from "@/lib/activity";

export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
  // guessing tester codes: limited per person and per address
  const lim = await rateLimitAll([
    [`tester:user:${userId}`, LIMITS.testerRedeemPerUser],
    [`tester:ip:${clientIpOf(req.headers)}`, LIMITS.testerRedeemPerIp],
  ]);
  if (!lim.ok) return tooManyRequests(lim);

  let body: { code?: unknown };
  try {
    body = await readJsonBody(req);
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const code = typeof body.code === "string" ? body.code.trim() : "";

  try {
    const r = await redeemInvite(userId, code);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    await logActivity(userId, "TESTER_REDEEM", `Tester link redeemed (${r.tier})`);
    return NextResponse.json(r);
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/tester/redeem" }); // shown on /admin/debug
    console.error("TESTER REDEEM ERROR:", e);
    return NextResponse.json({ error: "Could not redeem the link." }, { status: 500 });
  }
}
