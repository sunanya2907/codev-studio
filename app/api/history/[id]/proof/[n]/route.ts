import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { reportError } from "@/lib/debug-agent";
import { parseVerification } from "@/lib/docs";
import { proofStoreFromEnv, readProofShot } from "@/lib/proof";

export const dynamic = "force-dynamic"; // per-user data

// GET /api/history/<id>/proof/<n> -> screenshot n (1-5) of the build's last passing check, from Cloud Storage (lib/proof.ts).
// Owner only, paid plans only. Shown on the Documents page and added to the ZIP.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  try {
    const { id: rawId, n } = await params;
    const index = Number(n);
    if (!Number.isInteger(index) || index < 1 || index > 5) return NextResponse.json({ error: "Screenshot not found." }, { status: 404 });
    const [me, row] = await Promise.all([
      db.user.findUnique({ where: { id: session.user.id }, select: { tier: true } }),
      db.generationHistory.findFirst({ where: { id: rawId.slice(0, 64), userId: session.user.id }, select: { verification: true, status: true } }),
    ]);
    if (!me || me.tier === "FREE") return NextResponse.json({ error: "Project documents are part of the paid plans.", code: "PLAN_LOCKED" }, { status: 403 });
    if (!row || row.status !== "DONE") return NextResponse.json({ error: "Screenshot not found." }, { status: 404 });
    const ref = parseVerification(row.verification)?.proof?.[index - 1];
    const r = await readProofShot(ref, proofStoreFromEnv());
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
    return new Response(r.jpg as BodyInit, {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Disposition": `inline; filename="screenshot-${index}.jpg"` },
    });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/history/[id]/proof/[n]" }); // shown on /admin/debug
    return NextResponse.json({ error: "The screenshot could not be loaded right now." }, { status: 500 });
  }
}
