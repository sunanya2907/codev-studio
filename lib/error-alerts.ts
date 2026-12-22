// Email to the admins when an error appears for the FIRST time, or comes back after it was marked resolved (lib/debug-agent.ts).
// A repeat of a known error never sends mail: its count simply goes up on /admin/debug.
// Uses the same SMTP settings as the sign-in codes (EMAIL_SERVER, EMAIL_FROM), so it costs nothing extra.
//   ERROR_ALERT_EMAILS   who gets them (comma-separated); default: ADMIN_EMAILS
//   ERROR_ALERTS_PER_HOUR at most this many alert emails per hour across all servers (default 10)
//   ERROR_ALERTS=off     no alert emails
import { rateLimit } from "@/lib/rate-limit";

export type Env = Record<string, string | undefined>;
export type ErrorAlert = { kind: "new" | "back"; source: string; message: string; route?: string | null; count: number };
export type SendMail = (m: { to: string[]; subject: string; text: string }) => Promise<void>;

export function alertRecipients(env: Env): string[] {
  if ((env.ERROR_ALERTS || "").toLowerCase() === "off") return [];
  if (!env.EMAIL_SERVER?.trim() || !env.EMAIL_FROM?.trim()) return [];
  const list = (env.ERROR_ALERT_EMAILS?.trim() ? env.ERROR_ALERT_EMAILS : env.ADMIN_EMAILS) || "";
  return [...new Set(list.split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))];
}

/** The email. The message was already redacted (no keys, tokens or emails) before it was stored. */
export function alertEmail(a: ErrorAlert, env: Env): { subject: string; text: string } {
  const site = (env.AUTH_URL || env.NEXTAUTH_URL || "").replace(/\/+$/, "");
  const first = a.message.split("\n")[0].slice(0, 120);
  const what = a.kind === "new" ? "New error" : "Error is back (it was marked resolved)";
  return {
    subject: `[Build_Core] ${what}: ${first}`,
    text: [
      `${what} on the ${a.source}${a.route ? ` at ${a.route}` : ""}.`,
      "",
      a.message.slice(0, 1500),
      "",
      a.kind === "back" ? `Seen ${a.count} times in total.` : "Seen once so far. Repeats of this error will not send more emails.",
      `The debugging agent writes a diagnosis on ${site ? `${site}/admin/debug` : "/admin/debug"}.`,
    ].join("\n"),
  };
}

const smtpSend: SendMail = async ({ to, subject, text }) => {
  const nodemailer = (await import("nodemailer")).default;
  await nodemailer.createTransport(process.env.EMAIL_SERVER!.trim()).sendMail({ from: process.env.EMAIL_FROM!.trim(), to: to.join(", "), subject, text });
};

/** Sends the alert if alerts are on and the hourly cap allows. Never throws. Returns whether an email went out. */
export async function sendErrorAlert(a: ErrorAlert, deps: { env?: Env; send?: SendMail } = {}): Promise<boolean> {
  const env = deps.env ?? process.env;
  try {
    const to = alertRecipients(env);
    if (!to.length) return false;
    const perHour = Math.max(1, Number(env.ERROR_ALERTS_PER_HOUR) || 10);
    if (!(await rateLimit("alerts:errors", { max: perHour, windowMs: 3_600_000 })).ok) return false;
    const { subject, text } = alertEmail(a, env);
    await (deps.send ?? smtpSend)({ to, subject, text });
    return true;
  } catch (e) {
    console.warn("[error-alerts] could not send:", (e as Error)?.message); // never reported as an error itself (no loop)
    return false;
  }
}
