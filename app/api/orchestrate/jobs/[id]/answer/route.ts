import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { auth } from "@/auth";
import { readJsonBody } from "@/lib/body-limit";
import { queue } from "@/lib/build/queue-store";

export const dynamic = "force-dynamic";

/**
 * The person's answer to a question their running build asked (lib/build/job-runner.ts, shown in the progress panel):
 *   POST /api/orchestrate/jobs/<jobId>/answer  { qid: 1, choice: "retry" }
 * Only the owner of a RUNNING job can answer, once per question: the first answer counts (theirs, or the build's default after
 * the wait). The worker checks that the choice is one of the question's options. Free: no tokens.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const { id } = await params;
  let body: { qid?: unknown; choice?: unknown };
  try {
    body = await readJsonBody(req);
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const qid = Number(body.qid);
  const choice = typeof body.choice === "string" ? body.choice.trim() : "";
  if (!Number.isInteger(qid) || qid < 1 || qid > 50 || !/^[a-z0-9_-]{1,40}$/i.test(choice)) {
    return NextResponse.json({ error: "Invalid answer." }, { status: 400 });
  }
  try {
    const r = await queue.answer(session.user.id, id.slice(0, 64), qid, choice);
    if (r === "not-found") return NextResponse.json({ error: "Build not found." }, { status: 404 });
    if (r === "closed") return NextResponse.json({ error: "This build has already finished." }, { status: 409 });
    if (r === "taken") return NextResponse.json({ error: "This question was already answered." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/orchestrate/jobs/[id]/answer" }); // shown on /admin/debug
    return NextResponse.json({ error: "Could not save your answer. Please try again." }, { status: 500 });
  }
}
