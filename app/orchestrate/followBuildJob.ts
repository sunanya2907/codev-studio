// Follows a queued build from the browser: polls GET /api/orchestrate/jobs/<id>?after=<seq> and reports progress.
// Plain functions (no React, no globals) so it can be tested; EditorClient passes its state setters in as callbacks.
//
// Why polling and not one long connection: a build can run for many minutes and wait in a queue first. A request that
// has to stay open that long is cut by hosts (300 s on Vercel) and by flaky mobile networks; a poll that fails is just
// tried again. The server keeps every event, so nothing is lost between polls.

export type JobEvent = { seq: number; type: string; [key: string]: unknown };

export type BuildDone = {
  historyId: string;
  tier?: string;
  tokenBalance?: number;
  qaPending?: boolean;
  flowPending?: boolean;
  pagesPending?: boolean;
  aiProviders?: string[];
};

export type FollowResult =
  | { kind: "done"; done: BuildDone }
  | { kind: "error"; error: string }
  /** Could not follow any more (network, timeout, unknown job). The build may well be running: check the history. */
  | { kind: "unreachable" };

export type FollowOptions = {
  onEvent?: (event: JobEvent) => void;
  /** Called after every successful poll: status, the place in the queue (null when not waiting) and ms since the worker's last heartbeat. */
  onPoll?: (info: { status: string; position: number | null; beatAgoMs: number | null }) => void;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Pause between polls while the build runs / while it waits in the queue. */
  runningIntervalMs?: number;
  queuedIntervalMs?: number;
  /** Stop following after this long (the build keeps running on the server). */
  maxMs?: number;
  /** Consecutive failed polls before giving up. */
  maxFailures?: number;
  now?: () => number;
  signal?: AbortSignal;
};

type PollBody = { status?: string; position?: number | null; events?: JobEvent[]; last?: number; final?: boolean; beatAgoMs?: number | null };

export async function followBuildJob(jobId: string, opts: FollowOptions = {}): Promise<FollowResult> {
  const doFetch = opts.fetchFn ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const runningMs = opts.runningIntervalMs ?? 1500;
  const queuedMs = opts.queuedIntervalMs ?? 3000;
  const maxMs = opts.maxMs ?? 60 * 60_000;
  const maxFailures = opts.maxFailures ?? 20;
  const startedAt = now();

  let after = 0;
  let failures = 0;
  let doneEvent: BuildDone | null = null;
  let errorText: string | null = null;

  while (now() - startedAt < maxMs) {
    if (opts.signal?.aborted) return { kind: "unreachable" };

    let body: PollBody | null = null;
    let status = 0;
    try {
      const res = await doFetch(`/api/orchestrate/jobs/${encodeURIComponent(jobId)}?after=${after}`, { cache: "no-store", signal: opts.signal });
      status = res.status;
      if (res.ok) body = (await res.json()) as PollBody;
    } catch {
      // network hiccup: counted below
    }

    if (status === 401) return { kind: "error", error: "Your session has expired. Please sign in again; your build keeps running." };
    if (status === 404) return { kind: "unreachable" }; // not our job (or pruned): the history knows more

    if (!body) {
      if (++failures >= maxFailures) return { kind: "unreachable" };
      await sleep(Math.min(1000 * 2 ** Math.min(failures, 4), 15_000)); // 2 s, 4 s, 8 s, 15 s ...
      continue;
    }
    failures = 0;

    for (const ev of body.events ?? []) {
      opts.onEvent?.(ev);
      if (ev.type === "done" && typeof ev.historyId === "string") doneEvent = ev as unknown as BuildDone;
      else if (ev.type === "error") errorText = typeof ev.error === "string" ? ev.error : "The build failed.";
    }
    if (typeof body.last === "number") after = Math.max(after, body.last);
    opts.onPoll?.({ status: body.status ?? "", position: body.position ?? null, beatAgoMs: typeof body.beatAgoMs === "number" ? body.beatAgoMs : null });

    if (doneEvent) return { kind: "done", done: doneEvent };
    if (errorText) return { kind: "error", error: errorText };
    if (body.final) {
      // Over without a done/error event: a failed job still tells the user; anything else: look at the history.
      if (body.status === "FAILED") return { kind: "error", error: "The build failed. Your tokens were returned." };
      return { kind: "unreachable" };
    }
    await sleep(body.status === "QUEUED" ? queuedMs : runningMs);
  }
  return { kind: "unreachable" };
}

/** Loads one finished build from the history (the job events carry no code). null when it cannot be read. */
export async function fetchBuildItem(historyId: string, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchFn(`/api/history?id=${encodeURIComponent(historyId)}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { history?: Record<string, unknown>[] };
    return Array.isArray(data.history) && data.history[0] ? data.history[0] : null;
  } catch {
    return null;
  }
}
