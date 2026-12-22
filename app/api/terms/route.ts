import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { parseConsent, TERMS_VERSION } from "@/lib/consent";

// POST /api/terms  { acceptTerms: true, adult: true, improve: boolean }
// The consent page (/terms-consent). The terms, the privacy notice and "18 or older" are required to use the studio; "improve"
// (may we use your prompts to improve Build_Core?) is a separate, optional choice that is off unless it is exactly true.
// Every decision is recorded (ConsentRecord) as proof of consent. lib/consent.ts holds the rules.
export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

  const parsed = parseConsent(await readJsonBody(req).catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { improve } = parsed.choice;

  try {
    const now = new Date();
    await db.$transaction([
      db.user.update({
        where: { id: userId },
        data: { termsAccepted: true, termsAcceptedAt: now, termsVersion: TERMS_VERSION, ageConfirmedAt: now, improveConsent: improve, improveConsentAt: now },
      }),
      db.consentRecord.create({ data: { userId, purpose: "TERMS", granted: true, version: TERMS_VERSION, source: "consent-page" } }),
      db.consentRecord.create({ data: { userId, purpose: "IMPROVE", granted: improve, version: TERMS_VERSION, source: "consent-page" } }),
    ]);
    return NextResponse.json({ success: true, version: TERMS_VERSION, improve });
  } catch (error: unknown) {
    void reportError(error, { source: "server", route: "/api/terms" }); // shown on /admin/debug
    console.error("TERMS ERROR:", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Your choice could not be saved. Please try again." }, { status: 500 });
  }
}
