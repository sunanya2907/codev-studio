// In-app notifications (the bell in the navbar) and, when asked, the same message by email. Written by Build_Core, not by the AI.
//   await notify(order.userId, { type: "order", title: "Order shipped", body: "Your order is on its way.", link: "/orders/" + order.id, email: true });
//   await notifyAdmins({ type: "new-order", title: "New order", body: "Order " + id + " was placed.", link: "/admin/orders" });
import { db } from "@/lib/db";
import { sendTemplate } from "@/lib/email-templates";

export type NotificationInput = {
  type: string;
  title: string;
  body: string;
  /** a page of this site, e.g. "/orders/abc" (anything else is dropped) */
  link?: string | null;
  /** also send it by email to the user's address */
  email?: boolean;
};

const clean = (s: string, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
export const safePath = (p: string | null | undefined): string | null =>
  typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && !/[\\\r\n]/.test(p) && p.length <= 300 ? p : null;

/** Adds a notification for one user. Never throws: a failed notification must not break the request that caused it. */
export async function notify(userId: string, n: NotificationInput): Promise<boolean> {
  try {
    const data = { userId, type: clean(n.type, 40) || "info", title: clean(n.title, 120) || "Notification", body: clean(n.body, 1000), link: safePath(n.link) };
    await (db as any).notification.create({ data });
    if (n.email) {
      const u = await (db as any).user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
      const origin = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
      if (u?.email) await sendTemplate(u.email, "notification", { name: u.name, title: data.title, message: data.body, link: data.link && origin ? origin + data.link : null });
    }
    return true;
  } catch (e) {
    console.error("NOTIFY ERROR:", e);
    return false;
  }
}

/** The same notification for every administrator. */
export async function notifyAdmins(n: NotificationInput): Promise<number> {
  try {
    const admins: { id: string }[] = await (db as any).user.findMany({ where: { role: "ADMIN" }, select: { id: true }, take: 50 });
    let sent = 0;
    for (const a of admins) if (await notify(a.id, n)) sent++;
    return sent;
  } catch (e) {
    console.error("NOTIFY ADMINS ERROR:", e);
    return 0;
  }
}
