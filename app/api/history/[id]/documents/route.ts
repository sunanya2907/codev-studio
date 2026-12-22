import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { reportError } from "@/lib/debug-agent";
import { STANDARD_PRICE_LABEL } from "@/lib/plans";
import { documentsOfBuild, parseVerification } from "@/lib/docs";

export const dynamic = "force-dynamic"; // per-user data: never cached

// GET /api/history/<id>/documents -> { files: [{ path, content }] }: the build's SRS, diagrams, test and security reports
// (lib/docs). Owner only, paid plans only (like the code itself). The editor adds them to the ZIP and the GitHub push.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  try {
    const me = await db.user.findUnique({ where: { id: session.user.id }, select: { tier: true } });
    if (!me || me.tier === "FREE") {
      return NextResponse.json({ error: `Project documents are part of the paid plans. Upgrade to Standard (${STANDARD_PRICE_LABEL}).`, code: "PLAN_LOCKED" }, { status: 403 });
    }
    const id = (await params).id.slice(0, 64);
    const row = await db.generationHistory.findFirst({ where: { id, userId: session.user.id } });
    if (!row) return NextResponse.json({ error: "Build not found." }, { status: 404 });
    if (row.status !== "DONE") return NextResponse.json({ error: "The documents are made when the build has finished." }, { status: 409 });
    // the proof screenshots: their numbers, titles and addresses (the images: /api/history/<id>/proof/<n>)
    const proof = (parseVerification(row.verification)?.proof ?? []).map((p, i) => ({ n: i + 1, title: p.title, route: p.route }));
    return NextResponse.json({ files: documentsOfBuild(row), proof }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/history/[id]/documents" }); // shown on /admin/debug
    return NextResponse.json({ error: "The documents could not be made right now." }, { status: 500 });
  }
}
