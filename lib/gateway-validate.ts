// Pure input checks of the trial gateway (no database, no secrets), so they can be tested on their own.
export const TOKEN_RE = /^bcg_[a-f0-9]{64}$/;

type Bad = { ok: false; status: number; error: string };
const bad = (error: string, status = 400): Bad => ({ ok: false, status, error });
const isObj = (b: unknown): b is Record<string, unknown> => !!b && typeof b === "object" && !Array.isArray(b);
const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);

const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, "$1***$2");

/** Trial emails go ONLY to the owner of the Build_Core account (so the gateway can never be used to spam people). */
export function parseEmailInput(b: unknown, ownerEmail: string) {
  if (!isObj(b)) return bad("Invalid request.");
  const to = str(b.to, 254)?.trim().toLowerCase();
  const subject = str(b.subject, 150)?.replace(/[\r\n]+/g, " ").trim();
  const text = str(b.text, 5000)?.trim();
  if (!to || !subject || !text) return bad("to, subject and text are required.");
  if (to !== ownerEmail.trim().toLowerCase()) {
    return bad("Trial emails can only be sent to the owner of the Build_Core account (" + maskEmail(ownerEmail) + "). Add your own email provider key for other recipients.", 403);
  }
  return { ok: true as const, to, subject, text };
}

export function parseAiInput(b: unknown) {
  if (!isObj(b)) return bad("Invalid request.");
  const prompt = str(b.prompt, 4000)?.trim();
  const system = b.system == null ? "" : str(b.system, 1000);
  if (!prompt) return bad("prompt is required (4000 characters at most).");
  if (system === null) return bad("system is too long (1000 characters at most).");
  return { ok: true as const, prompt, system: system.trim() };
}

/** Return addresses for the payment page: http(s) only, no credentials, plain length limit. */
export function safeReturnUrl(u: unknown): string | null {
  if (typeof u !== "string" || u.length > 500) return null;
  try {
    const url = new URL(u.replace("{CHECKOUT_SESSION_ID}", "SESSIONID"));
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return u;
  } catch {
    return null;
  }
}

export function parseCheckoutInput(b: unknown) {
  if (!isObj(b)) return bad("Invalid request.");
  const currency = str(b.currency, 3)?.toLowerCase();
  const successUrl = safeReturnUrl(b.successUrl);
  const cancelUrl = safeReturnUrl(b.cancelUrl);
  if (!currency || !/^[a-z]{3}$/.test(currency)) return bad("currency must be a 3 letter code such as usd or inr.");
  if (!successUrl || !cancelUrl) return bad("successUrl and cancelUrl must be http(s) addresses.");
  if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 20) return bad("items must have 1 to 20 entries.");
  const items: { name: string; unitAmount: number; quantity: number }[] = [];
  let total = 0;
  for (const it of b.items) {
    if (!isObj(it)) return bad("Invalid item.");
    const name = str(it.name, 100)?.trim();
    const unitAmount = it.unitAmount;
    const quantity = it.quantity;
    if (!name) return bad("Every item needs a name (100 characters at most).");
    if (typeof unitAmount !== "number" || !Number.isInteger(unitAmount) || unitAmount < 50 || unitAmount > 1_000_000) return bad("unitAmount is a whole number in the smallest currency unit (50 to 1000000).");
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return bad("quantity is a whole number from 1 to 99.");
    total += unitAmount * quantity;
    items.push({ name, unitAmount, quantity });
  }
  if (total > 5_000_000) return bad("The trial total is too large.");
  const reference = b.reference == null ? "" : (str(b.reference, 100) ?? "");
  return { ok: true as const, currency, successUrl, cancelUrl, items, reference };
}
