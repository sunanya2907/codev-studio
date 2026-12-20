// Follows the check of a customization (a VERIFY_VERSION job) from the browser, and loads what is saved afterwards.
// Plain functions (no React) so it can be tested; EditorClient passes its state setters in.
import { fetchBuildItem, followBuildJob, type JobEvent } from "./followBuildJob";

export type VersionCheckResult =
  | { kind: "saved"; item: Record<string, unknown> | null; repairs: number }
  | { kind: "failed"; error: string; item: Record<string, unknown> | null }
  | { kind: "unreachable"; item: Record<string, unknown> | null };

/** A short, plain progress line for a check event (null = nothing new to say). */
export function describeCheckEvent(e: JobEvent): string | null {
  if (e.type === "started") return "Checking your change: installing and building your site with the change.";
  if (e.type === "verify") {
    const round = typeof e.round === "number" ? e.round : 0;
    if (e.status === "start") return round <= 1 ? "Checking your change: building and testing it." : `Check round ${round}: testing the repaired version.`;
    if (e.status === "fixing") return `The check found ${typeof e.errors === "number" ? e.errors : "some"} problem(s). Repairing them automatically (round ${round}).`;
    if (e.status === "passed") return "Every check passed. Saving your change.";
  }
  return null;
}

export async function followVersionCheck(
  jobId: string,
  historyId: string,
  opts: { onProgress?: (line: string) => void; fetchFn?: typeof fetch; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal } = {},
): Promise<VersionCheckResult> {
  const r = await followBuildJob(jobId, {
    onEvent: (e) => {
      const line = describeCheckEvent(e);
      if (line) opts.onProgress?.(line);
    },
    fetchFn: opts.fetchFn,
    sleep: opts.sleep,
    signal: opts.signal,
    maxMs: 45 * 60_000,
  });
  // whatever happened, the saved build is the truth: load it so the editor shows exactly what is saved
  const item = await fetchBuildItem(historyId, opts.fetchFn);
  if (r.kind === "done") {
    const repairs = Number((r.done as unknown as { repairs?: number }).repairs ?? 0);
    return { kind: "saved", item, repairs: Number.isFinite(repairs) ? repairs : 0 };
  }
  if (r.kind === "error") return { kind: "failed", error: r.error, item };
  return { kind: "unreachable", item };
}
