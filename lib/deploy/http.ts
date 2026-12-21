// Small JSON client shared by the Vercel and Neon clients (lib/deploy). The person's token is sent in the Authorization header
// only: it is never put in a URL, never logged and never copied into an error message.
export type Fetch = typeof fetch;
export type ApiResult<T> = { ok: boolean; status: number; data: T };

export class DeployApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public provider: "vercel" | "neon" | "github" | "render" | "railway" | "heroku" | "digitalocean",
    public code?: string
  ) {
    super(message);
  }
}

/** A provider's error text, shortened, with anything that looks like a secret or a connection string removed. */
export function cleanMessage(raw: unknown): string {
  const s = typeof raw === "string" ? raw : "";
  return s
    .replace(/postgres(ql)?:\/\/\S+/gi, "[connection string]")
    .replace(/\b(Bearer\s+)?[A-Za-z0-9_-]{32,}\b/g, "[hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

export async function callJson<T = any>( // eslint-disable-line @typescript-eslint/no-explicit-any -- provider JSON is checked field by field by the callers
  fetchFn: Fetch,
  url: string,
  token: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; raw?: BodyInit; timeoutMs?: number } = {}
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json", ...(init.headers ?? {}) };
  if (init.body !== undefined && !init.raw) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: init.method ?? (init.body !== undefined || init.raw !== undefined ? "POST" : "GET"),
      headers,
      body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
      signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
      cache: "no-store",
    });
  } catch (e) {
    const timeout = e instanceof Error && /abort|timeout/i.test(e.name + e.message);
    return { ok: false, status: timeout ? 504 : 502, data: { error: { message: timeout ? "The service did not answer in time." : "The service could not be reached." } } as T };
  }
  const text = await res.text().catch(() => "");
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: { message: text.slice(0, 200) } };
  }
  return { ok: res.ok, status: res.status, data: data as T };
}

/** Runs `work` over `items` with at most `n` at a time, keeping the order of the results. */
export async function pool<I, O>(items: readonly I[], n: number, work: (item: I, index: number) => Promise<O>): Promise<O[]> {
  const out: O[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}
