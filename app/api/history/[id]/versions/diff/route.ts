import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { current, diffSnapshots, VersionError, versionsOf } from "@/lib/versions";
import { versionStore } from "@/lib/versions-db";
import type { FileDiff } from "@/lib/diff";

export const dynamic = "force-dynamic";

/** At most this many diff lines go to the browser; the rest of a large change is summarised per file. */
const MAX_LINES = 6000;

/**
 * What changed between two versions of a build, file by file.
 *   GET /api/history/<id>/versions/diff?to=5&from=4   (to: default the current version; from: default the one before `to`)
 * -> { from, to, files: [{ path, status, added, removed, hunks, tooLarge? }], truncated }
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const me = await db.user.findUnique({ where: { id: session.user.id }, select: { tier: true } });
  if (!me || me.tier === "FREE") return NextResponse.json({ error: "Version history is part of the paid plans.", code: "PLAN_LOCKED" }, { status: 403 });
  const historyId = (await params).id.slice(0, 64);
  const url = new URL(req.url);
  try {
    const list = await versionsOf(versionStore, historyId, session.user.id);
    const toN = url.searchParams.get("to") ? Number(url.searchParams.get("to")) : current(list)?.number;
    const to = list.find((v) => v.number === toN);
    if (!to) return NextResponse.json({ error: "That version does not exist." }, { status: 404 });
    const fromN = url.searchParams.get("from") ? Number(url.searchParams.get("from")) : to.parent ?? to.number - 1;
    const from = list.find((v) => v.number === fromN);
    if (!from) return NextResponse.json({ from: null, to: to.number, files: [], truncated: false, note: "This is the first version: there is nothing earlier to compare with." });

    const files = diffSnapshots(from, to);
    let budget = MAX_LINES;
    let truncated = false;
    const out: FileDiff[] = files.map((f) => {
      const lines = f.hunks.reduce((n, h) => n + h.lines.length, 0);
      if (lines <= budget) {
        budget -= lines;
        return f;
      }
      truncated = true;
      return { ...f, hunks: [], tooLarge: true };
    });
    return NextResponse.json({ from: from.number, to: to.number, files: out, truncated });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/history/[id]/versions/diff" }); // shown on /admin/debug
    if (e instanceof VersionError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    console.error("VERSION DIFF ERROR:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The comparison is not available right now." }, { status: 500 });
  }
}
