import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { readJsonBody } from "@/lib/body-limit";
import { reportError } from "@/lib/debug-agent";
import { SUITES, baselineRun, benchmarkAuthorized, listRuns } from "@/lib/benchmark-store";
import { clientIpOf, rateLimit, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const VERDICTS = ["pass", "regressed", "inconclusive", "no-baseline"];
const json = (d: unknown, status = 200) => NextResponse.json(d, { status, headers: { "Cache-Control": "no-store" } });

// GET ?suite=gate[&baseline=1] -> the published runs (public: the same numbers as /benchmark), or the baseline for the next run.
export async function GET(req: Request) {
  // public, and outside proxy.ts's per-address limit (the workflow calls it): limited here
  const lim = await rateLimit(`bench:ip:${clientIpOf(req.headers)}`, { max: 60, windowMs: 60_000 });
  if (!lim.ok) return tooManyRequests(lim);
  const url = new URL(req.url);
  const suite = url.searchParams.get("suite") || "full";
  if (!(SUITES as readonly string[]).includes(suite)) return json({ error: "Unknown suite." }, 400);
  try {
    if (url.searchParams.get("baseline") === "1") return json({ baseline: await baselineRun(suite) });
    return json({ runs: (await listRuns(suite)).map((run) => ({ ...run, records: undefined })) }); // per-prompt rows are on /benchmark
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/benchmark" }); // shown on /admin/debug
    return json({ error: "Could not read the benchmark." }, 500);
  }
}

// POST (Authorization: Bearer BENCHMARK_SECRET) -> stores one run. Sent by .github/workflows/benchmark.yml.
export async function POST(req: Request) {
  if (!process.env.BENCHMARK_SECRET) return json({ error: "BENCHMARK_SECRET is not set on this server." }, 503);
  if (!benchmarkAuthorized(req.headers.get("authorization"))) return json({ error: "Unauthorized." }, 401);
  let b: Record<string, unknown>;
  try {
    b = await readJsonBody(req);
  } catch {
    return json({ error: "Invalid or too large body." }, 400);
  }
  const str = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  const suite = str(b?.suite, 10);
  const verdict = str(b?.verdict, 20);
  const started = new Date(String(b?.startedAt));
  const finished = new Date(String(b?.finishedAt));
  if (!suite || !(SUITES as readonly string[]).includes(suite) || !verdict || !VERDICTS.includes(verdict)) return json({ error: "suite or verdict is not valid." }, 400);
  if (!b.summary || typeof b.summary !== "object" || !Array.isArray(b.records) || b.records.length > 60) return json({ error: "summary and records are required." }, 400);
  if (isNaN(started.getTime()) || isNaN(finished.getTime())) return json({ error: "startedAt and finishedAt are required." }, 400);
  try {
    const run = await db.benchmarkRun.create({
      data: {
        suite,
        verdict,
        commit: str(b.commit, 64),
        ref: str(b.ref, 120),
        event: str(b.event, 40),
        summary: JSON.stringify(b.summary),
        records: JSON.stringify(b.records),
        regressions: JSON.stringify(Array.isArray(b.regressions) ? b.regressions.slice(0, 20).map((r) => String(r).slice(0, 300)) : []),
        startedAt: started,
        finishedAt: finished,
      },
      select: { id: true },
    });
    return json({ ok: true, id: run.id }, 201);
  } catch (e) {
    void reportError(e, { source: "server", route: "/api/benchmark" }); // shown on /admin/debug
    return json({ error: "Could not store the run." }, 500);
  }
}
