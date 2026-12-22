import "server-only";
// Benchmark runs in the studio database (model BenchmarkRun): stored by POST /api/benchmark, read by /benchmark.
import { timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import type { BenchRecord, BenchSummary, Verdict } from "@/lib/benchmark";

export const SUITES = ["pilot", "gate", "full"] as const;
export type StoredRun = {
  id: string;
  suite: string;
  verdict: Verdict;
  commit: string | null;
  ref: string | null;
  event: string | null;
  summary: BenchSummary;
  records: BenchRecord[];
  regressions: string[];
  startedAt: string;
  finishedAt: string;
};

/** Bearer BENCHMARK_SECRET, compared in constant time. No secret set = nobody can post. */
export function benchmarkAuthorized(header: string | null, secret = process.env.BENCHMARK_SECRET): boolean {
  if (!secret || secret.trim().length < 24) return false;
  const a = Buffer.from(header ?? "");
  const b = Buffer.from(`Bearer ${secret.trim()}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

type Row = { id: string; suite: string; verdict: string; commit: string | null; ref: string | null; event: string | null; summary: string; records: string; regressions: string | null; startedAt: Date; finishedAt: Date };
const parse = <T,>(s: string | null, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
export const toRun = (r: Row): StoredRun => ({
  id: r.id, suite: r.suite, verdict: r.verdict as Verdict, commit: r.commit, ref: r.ref, event: r.event,
  summary: parse<BenchSummary>(r.summary, {} as BenchSummary), records: parse<BenchRecord[]>(r.records, []), regressions: parse<string[]>(r.regressions, []),
  startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt.toISOString(),
});

/** Runs of a suite, newest first. */
export async function listRuns(suite: string, take = 24): Promise<StoredRun[]> {
  return (await db.benchmarkRun.findMany({ where: { suite }, orderBy: { createdAt: "desc" }, take })).map(toRun);
}

/** The baseline for the next run: the newest run of the suite that was not inconclusive. */
export async function baselineRun(suite: string): Promise<StoredRun | null> {
  const r = await db.benchmarkRun.findFirst({ where: { suite, verdict: { not: "inconclusive" } }, orderBy: { createdAt: "desc" } });
  return r ? toRun(r) : null;
}
