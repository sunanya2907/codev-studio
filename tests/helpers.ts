// Test helpers: fake streaming HTTP responses (Server-Sent Events) and an adapter call context.
import type { AdapterCall, GenerateOptions } from "@/lib/ai/types";

/** A streaming Response whose body arrives in the given pieces (pieces may split an event in the middle). */
export function sse(pieces: string[], status = 200): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const p of pieces) c.enqueue(enc.encode(p));
        c.close();
      },
    }),
    { status, headers: { "content-type": "text/event-stream" } }
  );
}

export const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export type FetchCall = { url: string; init: RequestInit; body: any };

/** A fetch that records requests and answers with the next prepared Response. */
export function fakeFetch(...responses: (Response | (() => Response))[]) {
  const calls: FetchCall[] = [];
  const f = (async (url: any, init: any) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : undefined });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return typeof r === "function" ? r() : r;
  }) as unknown as typeof fetch;
  return { fetch: f, calls };
}

export function ctx(over: Partial<AdapterCall> & { fetch: typeof fetch }, opts: GenerateOptions = {}): AdapterCall {
  return {
    model: "m1",
    prompt: "hello",
    opts,
    env: { GEMINI_API_KEY: "gk", ANTHROPIC_API_KEY: "ak", OPENAI_API_KEY: "ok" },
    signal: new AbortController().signal,
    activity: () => {},
    maxTokens: 1000,
    now: Date.now,
    ...over,
  };
}
