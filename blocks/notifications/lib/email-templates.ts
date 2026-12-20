// Ready-made emails (plain text + HTML). Every value is escaped, so a name like <script> arrives as text. Written by Build_Core.
//   await sendTemplate(user.email, "order-confirmation", { name: user.name, orderId, total: "₹1,250.00", link: origin + "/orders/" + id });
import { sendEmail, type EmailResult } from "@/lib/gateway";

export type EmailKind = "welcome" | "password-reset" | "order-confirmation" | "booking-confirmation" | "notification";
export type EmailData = {
  name?: string | null;
  /** an absolute https:// (or http://localhost) link the email points to */
  link?: string | null;
  orderId?: string | null;
  total?: string | null;
  when?: string | null;
  title?: string | null;
  message?: string | null;
};
export type RenderedEmail = { subject: string; text: string; html: string };

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const clean = (s: string | null | undefined, max = 300) => String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, max);
const safeLink = (s: string | null | undefined) => {
  const v = String(s ?? "").trim();
  return /^https:\/\/[^\s"'<>]+$/.test(v) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s"'<>]*)?$/.test(v) ? v : "";
};

export function renderEmail(kind: EmailKind, data: EmailData = {}, siteName = process.env.NEXT_PUBLIC_SITE_NAME || "our site"): RenderedEmail {
  const site = clean(siteName, 80) || "our site";
  const hi = clean(data.name, 80) ? "Hi " + clean(data.name, 80) + "," : "Hello,";
  const link = safeLink(data.link);
  let subject = "";
  const lines: string[] = [];
  let button = "";
  switch (kind) {
    case "welcome":
      subject = "Welcome to " + site;
      lines.push("Your account is ready. We are glad to have you.");
      button = "Open " + site;
      break;
    case "password-reset":
      subject = "Reset your password";
      lines.push("Someone asked to reset the password of your account. The link works once, for 1 hour.", "If it was not you, ignore this email: your password stays the same.");
      button = "Choose a new password";
      break;
    case "order-confirmation":
      subject = "Order confirmed" + (clean(data.orderId, 40) ? " #" + clean(data.orderId, 40) : "");
      lines.push("Thank you for your order." + (clean(data.total, 40) ? " Total: " + clean(data.total, 40) + "." : ""), "We will let you know when it is on its way.");
      button = "View your order";
      break;
    case "booking-confirmation":
      subject = "Booking confirmed" + (clean(data.when, 80) ? ": " + clean(data.when, 80) : "");
      lines.push("Your booking is confirmed" + (clean(data.when, 80) ? " for " + clean(data.when, 80) : "") + ".", "If you need to change it, use the link below.");
      button = "View your booking";
      break;
    default:
      subject = clean(data.title, 120) || "A message from " + site;
      lines.push(clean(data.message, 1000) || "You have a new notification.");
      button = "Open";
  }
  const text = [hi, "", ...lines, ...(link ? ["", button + ": " + link] : []), "", "— " + site].join("\n");
  const html =
    '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">' +
    "<p>" + escapeHtml(hi) + "</p>" +
    lines.map((l) => '<p style="line-height:1.5">' + escapeHtml(l) + "</p>").join("") +
    (link ? '<p><a href="' + escapeHtml(link) + '" style="display:inline-block;background:#111;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">' + escapeHtml(button) + "</a></p>" : "") +
    '<p style="color:#666;font-size:13px">— ' + escapeHtml(site) + "</p></div>";
  return { subject: clean(subject, 150), text, html };
}

/** Renders and sends one email. Never throws (see sendEmail in lib/gateway.ts). */
export async function sendTemplate(to: string, kind: EmailKind, data: EmailData = {}): Promise<EmailResult> {
  const e = renderEmail(kind, data);
  return sendEmail({ to, subject: e.subject, text: e.text, html: e.html });
}
