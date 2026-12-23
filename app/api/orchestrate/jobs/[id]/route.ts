import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { auth } from "@/auth";
import { queue } from "@/lib/build/queue-store";

export const dynamic = "force-dynamic"; // per-user progress: never cached

/**
 * Progress of one build job. The browser polls this every second or two:
 *   GET /api/orchestrate/jobs/<jobId>?after=<last seq it has seen>
 * -> { status, position, beatAgoMs, events: [{ seq, type, ago, ... }], last, final }
 * `position` is the place in the queue while the job waits; `final` says the job is over and every event was returned.
 * `ago` (ms since an event was written) and `beatAgoMs` (ms since the worker's heartbeat) let a page opened later show real times.
 * Only the owner of the job can read it.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const { id } = await params;
  const after = Number(new URL(req.url).searchParams.get("after") || 0);
  try {
    const poll = await queue.poll(session.user.id, id.slice(0, 64), Number.isFinite(after) ? after : 0);
    if (!poll) return NextResponse.json({ error: "Build not found." }, { status: 404 });
    return NextResponse.json(poll, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/orchestrate/jobs/[id]" }); // shown on /admin/debug
    console.error("JOB POLL ERROR:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not read the build progress." }, { status: 500 });
  }
}
