import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { auth } from "@/auth";
import { readJsonBody } from "@/lib/body-limit";
import { queue } from "@/lib/build/queue-store";
import { emailConfigured } from "@/lib/build-notify";

export const dynamic = "force-dynamic";

/**
 * "Notify me by email" for one build (website or app):  POST /api/orchestrate/jobs/<jobId>/notify  { on: true }
 * The worker then emails the owner when the build is ready, when it stopped, and when it waits for their answer (lib/build-notify.ts).
 * Only the owner, only while the build waits or runs. Free.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  if (!emailConfigured(process.env)) return NextResponse.json({ error: "Email is not set up on this server." }, { status: 503 });
  const { id } = await params;
  let body: { on?: unknown };
  try {
    body = await readJsonBody(req);
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.on !== "boolean") return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  try {
    const r = await queue.setNotify(session.user.id, id.slice(0, 64), body.on);
    if (r === "not-found") return NextResponse.json({ error: "Build not found." }, { status: 404 });
    if (r === "closed") return NextResponse.json({ error: "This build has already finished." }, { status: 409 });
    return NextResponse.json({ ok: true, on: body.on });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/orchestrate/jobs/[id]/notify" }); // shown on /admin/debug
    return NextResponse.json({ error: "Could not save this setting. Please try again." }, { status: 500 });
  }
}
