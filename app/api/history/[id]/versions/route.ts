import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { readJsonBody } from "@/lib/body-limit";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { STANDARD_PRICE_LABEL } from "@/lib/plans";
import { checking, current, restore, toMeta, undo, VersionError, versionsOf, type VersionRow } from "@/lib/versions";
import { versionStore } from "@/lib/versions-db";

export const dynamic = "force-dynamic"; // per-user data: never cached

/**
 * Version history of one build (only its owner, only on a paid plan: versions hold code).
 *   GET  /api/history/<id>/versions            -> { versions: [...no code], current, checking, canUndo }
 *   GET  /api/history/<id>/versions?number=3   -> { version: {...with code} }
 *   POST /api/history/<id>/versions  { action: "undo" } | { action: "restore", number }  -> { version: {...with code} }
 */
async function owner(): Promise<{ userId: string } | NextResponse> {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const me = await db.user.findUnique({ where: { id: session.user.id }, select: { tier: true } });
  if (!me || me.tier === "FREE") {
    return NextResponse.json({ error: `Version history is part of the paid plans. Upgrade to Standard (${STANDARD_PRICE_LABEL}) to see, compare and restore versions.`, code: "PLAN_LOCKED" }, { status: 403 });
  }
  return { userId: session.user.id };
}

const full = (v: VersionRow) => ({ ...toMeta(v), spec: v.spec, frontend: v.frontend, backend: v.backend, database: v.database, qa: v.qa, flow: v.flow });

function failure(e: unknown) {
  if (e instanceof VersionError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  void reportError(e, { source: "server", route: "/api/history/[id]/versions" }); // shown on /admin/debug
  console.error("VERSIONS ERROR:", e instanceof Error ? e.message : e);
  return NextResponse.json({ error: "Version history is not available right now." }, { status: 500 });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await owner();
  if (who instanceof NextResponse) return who;
  const historyId = (await params).id.slice(0, 64);
  try {
    const list = await versionsOf(versionStore, historyId, who.userId);
    const n = new URL(req.url).searchParams.get("number");
    if (n !== null) {
      const v = list.find((x) => x.number === Number(n));
      return v ? NextResponse.json({ version: full(v) }) : NextResponse.json({ error: "That version does not exist." }, { status: 404 });
    }
    const cur = current(list);
    const parent = cur?.parent != null ? list.find((v) => v.number === cur.parent && v.status === "SAVED") : null;
    const chk = checking(list);
    return NextResponse.json({ versions: list.map(toMeta), current: cur?.number ?? null, checking: chk ? chk.number : null, canUndo: !!parent && !chk });
  } catch (e) {
    return failure(e);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await owner();
  if (who instanceof NextResponse) return who;
  const historyId = (await params).id.slice(0, 64);
  const body = (await readJsonBody(req).catch(() => null)) as { action?: string; number?: number } | null;
  try {
    if (body?.action === "undo") return NextResponse.json({ version: full(await undo(versionStore, historyId, who.userId)) });
    if (body?.action === "restore" && Number.isInteger(body.number)) return NextResponse.json({ version: full(await restore(versionStore, historyId, who.userId, body.number as number)) });
    return NextResponse.json({ error: 'Send { "action": "undo" } or { "action": "restore", "number": N }.' }, { status: 400 });
  } catch (e) {
    return failure(e);
  }
}
