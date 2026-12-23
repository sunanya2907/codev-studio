import { NextResponse } from "next/server";
import { reportError } from "@/lib/debug-agent";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { reconcileStaleBuilds } from "@/lib/builds";
import { STANDARD_PRICE_LABEL } from "@/lib/plans";
import { withoutShots } from "@/lib/build/browser";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = "force-dynamic"; // per-user data: never cached
export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = session.user.id;

    // A build whose server was killed is closed here and its token returned.
    await reconcileStaleBuilds(userId);

    // ?light=1 : only status fields (used to poll a running build without downloading code)
    if (new URL(request.url).searchParams.get("light") === "1") {
      const rows = await db.generationHistory.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, status: true, error: true, createdAt: true, prompt: true },
      });
      return NextResponse.json({ history: rows });
    }

    const me = await db.user.findUnique({ where: { id: userId }, select: { tier: true } });

    // ?id=<historyId> : ONE full item (the browser loads a finished build this way; the build events carry no code)
    const oneId = new URL(request.url).searchParams.get("id");
    const rows = oneId
      ? await db.generationHistory.findMany({ where: { id: oneId.slice(0, 64), userId }, take: 1 })
      : await db.generationHistory.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
          take: 50, // each row stores several large code blobs - don't send unbounded history
        });

    const LOCKED = `// Locked on Free Plan. Upgrade to Standard (${STANDARD_PRICE_LABEL}) to view, edit and export the code.`;
    const history =
      me?.tier === "FREE"
        ? rows.map((r: any) => ({ ...r, spec: LOCKED, backend: LOCKED, database: LOCKED, qa: LOCKED, flow: LOCKED }))
        : rows;

    // the list never carries the screenshots of failed builds (up to 400 KB each); the single item (?id=) does
    if (!oneId) for (const r of history) r.verification = withoutShots(r.verification);

    // a build that is still running gets its job: a page opened later follows it and rebuilds its progress from the job's events
    const building = history.filter((r: any) => r.status === "BUILDING").map((r: any) => r.id);
    if (building.length) {
      try {
        const jobs = await db.buildJob.findMany({ where: { historyId: { in: building }, userId }, orderBy: { createdAt: "desc" }, select: { id: true, historyId: true } });
        for (const r of history) r.jobId = jobs.find((j) => j.historyId === r.id)?.id ?? r.jobId;
      } catch {
        /* the list works without it: the page then follows the build through the history alone */
      }
    }

    return NextResponse.json({ history });
  } catch (error: unknown) {
    void reportError(error, { source: "server", route: "/api/history" }); // shown on /admin/debug
    console.error("FETCH HISTORY ERROR:", error);
    return NextResponse.json({ error: "Failed to fetch history." }, { status: 500 });
  }
}
