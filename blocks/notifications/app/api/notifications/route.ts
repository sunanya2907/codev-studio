import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";

// The signed-in user's own notifications (newest 30) and how many are unread. Written by Build_Core, not by the AI.
export async function GET(req: Request) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return unauthorized();
    const [items, unread] = await Promise.all([
      (db as any).notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true, type: true, title: true, body: true, link: true, readAt: true, createdAt: true } }),
      (db as any).notification.count({ where: { userId: user.id, readAt: null } }),
    ]);
    return NextResponse.json({ notifications: items, unread }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("NOTIFICATIONS ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
