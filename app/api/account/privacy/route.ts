import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { TERMS_VERSION } from "@/lib/consent";

export const dynamic = "force-dynamic"; // per-user data: never cached

// The person's privacy choices (/account/privacy).
//   GET  -> { improve, improveConsentAt, termsVersion, termsAcceptedAt, history: [{ purpose, granted, version, source, createdAt }] }
//   POST { improve: boolean } -> switches the optional "use my prompts to improve Build_Core" on or off, at any time, and records it.
async function who() {
  const session = await auth();
  return session?.user?.id ?? null;
}

export async function GET() {
  const userId = await who();
  if (!userId) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  try {
    const u = await db.user.findUnique({ where: { id: userId }, select: { improveConsent: true, improveConsentAt: true, termsVersion: true, termsAcceptedAt: true } });
    if (!u) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    const history = await db.consentRecord.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50, select: { purpose: true, granted: true, version: true, source: true, createdAt: true } });
    return NextResponse.json({ improve: u.improveConsent, improveConsentAt: u.improveConsentAt, termsVersion: u.termsVersion, termsAcceptedAt: u.termsAcceptedAt, currentVersion: TERMS_VERSION, history });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/account/privacy" });
    return NextResponse.json({ error: "Your privacy settings could not be loaded." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const userId = await who();
  if (!userId) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const body = (await readJsonBody(req).catch(() => null)) as { improve?: unknown } | null;
  if (typeof body?.improve !== "boolean") return NextResponse.json({ error: 'Send { "improve": true } or { "improve": false }.' }, { status: 400 });
  try {
    await db.$transaction([
      db.user.update({ where: { id: userId }, data: { improveConsent: body.improve, improveConsentAt: new Date() } }),
      db.consentRecord.create({ data: { userId, purpose: "IMPROVE", granted: body.improve, version: TERMS_VERSION, source: "privacy-settings" } }),
    ]);
    return NextResponse.json({ improve: body.improve });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/account/privacy" });
    return NextResponse.json({ error: "Your choice could not be saved. Please try again." }, { status: 500 });
  }
}
