import { NextResponse } from "next/server";
import { readTextBody } from "@/lib/body-limit";
import { auth } from "@/auth";
import { reportError } from "@/lib/debug-agent";
import { clientIpOf, rateLimitAll } from "@/lib/rate-limit";

// Receives browser errors from lib/debug-client.ts. Open to anonymous visitors (errors can
// happen before login) so it is size-limited and rate-limited.
export const maxDuration = 10;

export async function POST(req: Request) {
  try {
    // shared by every server copy (lib/rate-limit.ts): 20 reports a minute per address, 200 from everyone
    const lim = await rateLimitAll([
      [`debugreport:ip:${clientIpOf(req.headers)}`, { max: 20, windowMs: 60_000 }],
      ["debugreport:all", { max: 200, windowMs: 60_000 }],
    ]);
    if (!lim.ok) return NextResponse.json({ ok: false }, { status: 429, headers: { "Retry-After": String(lim.retryAfterSec) } });

    const raw = await readTextBody(req);
    if (raw.length > 20_000) return NextResponse.json({ ok: false }, { status: 413 });
    const body = JSON.parse(raw) as Record<string, unknown>;
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

    const message = str(body.message, 1000);
    if (!message) return NextResponse.json({ ok: false }, { status: 400 });

    const err = new Error(message);
    err.stack = str(body.stack, 6000);
    const session = await auth().catch(() => null);
    await reportError(err, { source: "client", route: str(body.route, 200), userId: session?.user?.id });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
}
