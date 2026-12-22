import "server-only";
// The server side of the consent rule (lib/consent.ts): routes that send a person's words to the AI (builds, changes, questions,
// prompt improvement, voice) refuse to work until the current terms, privacy notice and "18 or older" are accepted. The editor
// page already sends such people to /terms-consent; this also covers anyone calling the routes directly.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { needsConsent } from "@/lib/consent";

/** null = may continue; otherwise the response to return (403 CONSENT_REQUIRED, or 503 when it cannot be checked). */
export async function consentMissing(userId: string): Promise<NextResponse | null> {
  try {
    const u = await db.user.findUnique({ where: { id: userId }, select: { termsAccepted: true, termsVersion: true, ageConfirmedAt: true } });
    if (u && !needsConsent(u)) return null;
    return NextResponse.json({ error: "Please accept the updated Terms and Privacy Notice first (open the studio again to see them).", code: "CONSENT_REQUIRED" }, { status: 403 });
  } catch {
    return NextResponse.json({ error: "Please try again in a moment." }, { status: 503 });
  }
}
