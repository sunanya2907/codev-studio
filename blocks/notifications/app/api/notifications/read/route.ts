import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";

// Marks the signed-in user's notifications as read: { ids: [...] } or { all: true }. Never touches anyone else's.
const Body = z.union([z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(100) }).strict(), z.object({ all: z.literal(true) }).strict()]);

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return unauthorized();
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    const where = "ids" in parsed.data ? { userId: user.id, readAt: null, id: { in: parsed.data.ids } } : { userId: user.id, readAt: null };
    const r = await (db as any).notification.updateMany({ where, data: { readAt: new Date() } });
    return NextResponse.json({ updated: r.count });
  } catch (e) {
    console.error("NOTIFICATIONS READ ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
