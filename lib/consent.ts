// Consent and privacy rules of the studio (India's Digital Personal Data Protection Act 2023 and DPDP Rules 2025).
//
// 1. Using Build_Core needs agreement to the terms and the privacy notice, and confirmation of being 18 or older. Nothing else.
// 2. Using a person's prompts to improve Build_Core (analysis, tests, or training / tuning a model of our own) is a SEPARATE,
//    OPTIONAL choice: off unless they switch it on, and they can switch it off at any time (/account/privacy).
// 3. Only the person's OWN words (their prompts) can ever be used that way, with personal details removed, and never prompts
//    about children or health. Code and text written by the AI providers (Gemini, Claude, GPT) are never used to train a model:
//    their terms forbid it.
// 4. Every decision is recorded (ConsentRecord) as proof, and a new TERMS_VERSION asks everyone again.
// Pure (no database): the routes, the export script and the tests use it.
import { redact } from "@/lib/redact";

/** The date of the current terms and privacy notice. Changing it shows the consent page again to everyone. */
export const TERMS_VERSION = "2026-12-22";

export type ConsentUser = { termsAccepted: boolean; termsVersion: string | null; ageConfirmedAt: Date | string | null };

/** Must this person (re)accept the terms before using the studio? Acceptances of older terms do not count. */
export function needsConsent(u: ConsentUser): boolean {
  return !u.termsAccepted || u.termsVersion !== TERMS_VERSION || !u.ageConfirmedAt;
}

export type ConsentChoice = { acceptTerms: boolean; adult: boolean; improve: boolean };

/** The consent page's button: only once both required boxes are ticked (the optional one never matters). */
export const canContinue = (c: { terms: boolean; adult: boolean; loading?: boolean }) => c.terms && c.adult && !c.loading;

/** Reads the consent page's request. The two required boxes must be ticked; "improve" is false unless it is exactly true. */
export function parseConsent(body: unknown): { ok: true; choice: ConsentChoice } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.acceptTerms !== true) return { ok: false, error: "Please accept the Terms and the Privacy Notice to continue." };
  if (b.adult !== true) return { ok: false, error: "Build_Core is only for people who are 18 or older." };
  return { ok: true, choice: { acceptTerms: true, adult: true, improve: b.improve === true } };
}

// ------------------------------------------------------------------------------------------------- personal details out
const PERSONAL: [RegExp, string][] = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\b[A-Za-z0-9._-]{2,}@[A-Za-z]{2,20}\b/g, "[upi-id]"], // name@okhdfcbank, 98xxxxxxxx@ybl (e-mails are already gone)
  [/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, "[gstin]"],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, "[pan]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[number]"], // card and account numbers
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, "[aadhaar]"],
  [/(?:\+91[\s-]?|\b0)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, "[phone]"],
  [/\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g, "[phone]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]"],
  [/https?:\/\/\S*[?&](?:token|key|secret|code|sig|signature|password|auth)=\S+/gi, "[link]"],
];

/** The text with secrets (lib/redact.ts) and personal details (emails, phones, UPI IDs, PAN, Aadhaar, card numbers ...) removed. */
export function scrubPersonalData(text: string): string {
  let out = redact(String(text ?? ""));
  for (const [re, label] of PERSONAL) out = out.replace(re, label);
  return out;
}

/** Ideas about children or health are never used to improve Build_Core, even with consent (sensitive data). */
export const SENSITIVE_TOPIC = /\b(child|children|kids?|minors?|students?|school|baby|babies|teen\w*|patients?|doctors?|clinic|hospital|medical|health|disease|diagnos\w*|prescription|pregnan\w*|therapy|mental)\b/i;

export type ImprovementRow = { id: string; prompt: string; createdAt: Date; user: { improveConsent: boolean } };
export type ImprovementRecord = { ref: string; prompt: string; month: string };

/**
 * The rows that may be used to improve Build_Core: only from people who opted in, only their prompt (never the AI's output),
 * with personal details removed, without sensitive topics, and without the account it came from (a one-way reference only).
 */
export function improvementRecords(rows: ImprovementRow[], ref: (id: string) => string): ImprovementRecord[] {
  return rows
    .filter((r) => r.user.improveConsent === true && r.prompt?.trim() && !SENSITIVE_TOPIC.test(r.prompt))
    .map((r) => ({ ref: ref(r.id), prompt: scrubPersonalData(r.prompt).slice(0, 4000), month: r.createdAt.toISOString().slice(0, 7) }));
}

/** How long the activity and sign-in logs are kept (days): ACTIVITY_RETENTION_DAYS, 30 to 730, default 180. */
export function activityRetentionDays(env: Record<string, string | undefined> = process.env): number {
  const n = Math.floor(Number(env.ACTIVITY_RETENTION_DAYS));
  return Number.isFinite(n) && n >= 30 && n <= 730 ? n : 180;
}
