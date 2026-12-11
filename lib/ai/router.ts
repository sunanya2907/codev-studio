// The router: tries the models of an agent's chain in order, fails over to the next provider on any error, skips
// providers whose circuit is open, and gives up cleanly (AiUnavailableError) when time or options run out.
// No imports from the app (no database, no "server-only"): the real wiring lives in lib/ai/index.ts, tests use fakes.
import { CircuitBreaker } from "@/lib/ai/breaker";
import { resolveChain, entryLabel } from "@/lib/ai/config";
import {
  AiNotConfiguredError,
  AiUnavailableError,
  ProviderError,
  TRANSIENT_KINDS,
  type AiAttempt,
  type AiResult,
  type Env,
  type GenerateOptions,
  type ProviderAdapter,
  type ProviderErrorKind,
  type RouteEntry,
} from "@/lib/ai/types";

export type CallRecord = {
  userId?: string | null;
  purpose?: string;
  provider: RouteEntry["provider"];
  model: string;
  ok: boolean;
  ms: number;
  error?: string;
  tokensIn?: number;
  tokensOut?: number;
};

export type RouterDeps = {
  adapters: ProviderAdapter[];
  /** A function, so process.env is read at call time (the admin can change keys without a restart on some hosts). */
  env: () => Env;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called after every provider request (success or failure): usage statistics. Must never throw. */
  onCall?: (r: CallRecord) => void | Promise<void>;
  breaker?: CircuitBreaker;
  log?: Pick<Console, "log" | "warn" | "error">;
};

const DEFAULT_MAX_TOKENS = 32768;
const MIN_TIME_FOR_NEW_ATTEMPT_MS = 15_000; // do not start a new request when less than this is left of the deadline
const MIN_TIME_TO_RUN_MS = 3_000;

export function createRouter(deps: RouterDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const log = deps.log ?? console;
  const breaker = deps.breaker ?? new CircuitBreaker(now);
  const adapterOf = (p: RouteEntry["provider"]) => deps.adapters.find((a) => a.id === p);

  const chainFor = (agent?: string) => resolveChain(deps.env(), agent, deps.adapters);

  /** ONE request to ONE model, with a total timeout and a "no data for too long" timeout. Throws ProviderError. */
  async function callEntry(entry: RouteEntry, prompt: string, opts: GenerateOptions = {}) {
    const env = deps.env();
    const adapter = adapterOf(entry.provider);
    if (!adapter || !adapter.configured(env)) throw new ProviderError(`${entry.provider} is not configured`, "auth");

    const remaining = opts.deadline ? opts.deadline - now() : Infinity;
    if (remaining < MIN_TIME_TO_RUN_MS) throw new ProviderError("Not enough time left", "timeout");

    const attemptCap = opts.attemptTimeoutMs ?? (Number(env.AI_ATTEMPT_TIMEOUT_MS) || (env.VERCEL ? 240_000 : 480_000));
    const stallMs = Number(env.AI_STALL_MS) || 90_000; // nothing received for this long = the call is stuck
    const maxTokens = opts.maxOutputTokens || Number(env[`${entry.provider.toUpperCase()}_MAX_OUTPUT_TOKENS`]) || DEFAULT_MAX_TOKENS;

    const controller = new AbortController();
    let abortWhy = "";
    const total = setTimeout(() => {
      abortWhy = `no answer within ${Math.round(Math.min(attemptCap, remaining) / 1000)}s`;
      controller.abort();
    }, Math.min(attemptCap, remaining));
    let stall: ReturnType<typeof setTimeout> | undefined;
    const activity = () => {
      if (stall) clearTimeout(stall);
      stall = setTimeout(() => {
        abortWhy = `no data for ${Math.round(stallMs / 1000)}s`;
        controller.abort();
      }, stallMs);
    };

    try {
      activity();
      const out = await adapter.call({ model: entry.model, prompt, opts, env, fetch: doFetch, signal: controller.signal, activity, maxTokens, now });
      if (!out.text.trim()) throw new ProviderError("Empty response", "empty");
      return { ...out, text: out.text.trim() };
    } catch (err: unknown) {
      if (err instanceof ProviderError) throw err;
      if ((err as Error)?.name === "AbortError" || controller.signal.aborted) throw new ProviderError(`Timed out (${abortWhy || "aborted"})`, "timeout");
      throw new ProviderError(String((err as Error)?.message || err).slice(0, 300), "network");
    } finally {
      clearTimeout(total);
      if (stall) clearTimeout(stall);
    }
  }

  async function generateText(prompt: string, opts: GenerateOptions = {}): Promise<AiResult> {
    const env = deps.env();
    const chain = chainFor(opts.agent);
    if (!chain.length) throw new AiNotConfiguredError();

    const attempts: AiAttempt[] = [];
    const lastKind = new Map<string, ProviderErrorKind>();
    const rounds = Math.max(1, Number(env.AI_MAX_ROUNDS) || 2);

    for (let round = 0; round < rounds; round++) {
      // Round 1: the whole chain. Later rounds: only the models whose last failure can fix itself (busy, rate limit, timeout).
      let candidates = round === 0 ? chain : chain.filter((e) => TRANSIENT_KINDS.has(lastKind.get(entryLabel(e)) as ProviderErrorKind));
      if (!candidates.length) break;
      const open = candidates.filter((e) => breaker.allow(e.provider));
      if (open.length) candidates = open; // every provider "open": try them anyway rather than fail without trying

      for (const entry of candidates) {
        if (opts.deadline && attempts.length > 0 && opts.deadline - now() < MIN_TIME_FOR_NEW_ATTEMPT_MS) throw new AiUnavailableError(attempts);
        const started = now();
        try {
          const r = await callEntry(entry, prompt, opts);
          const ms = now() - started;
          attempts.push({ provider: entry.provider, model: entry.model, ok: true, ms });
          breaker.success(entry.provider);
          log.log("AI OK", JSON.stringify({ provider: entry.provider, model: entry.model, firstTokenMs: r.firstTokenMs, totalMs: ms, chars: r.text.length, finishReason: r.finishReason }));
          if (r.truncated) log.warn(`${entry.provider} answer was cut off (token limit); returning the partial answer.`);
          await safeOnCall(deps.onCall, { userId: opts.meta?.userId, purpose: opts.meta?.purpose, provider: entry.provider, model: entry.model, ok: true, ms, tokensIn: r.tokensIn, tokensOut: r.tokensOut });
          return { text: r.text, provider: entry.provider, model: entry.model, attempts, tokensIn: r.tokensIn, tokensOut: r.tokensOut, truncated: r.truncated };
        } catch (err) {
          const pe = err instanceof ProviderError ? err : new ProviderError(String((err as Error)?.message || err).slice(0, 300), "unknown");
          const ms = now() - started;
          attempts.push({ provider: entry.provider, model: entry.model, ok: false, error: `[${entry.provider}:${entry.model}] ${pe.message}`, ms });
          lastKind.set(entryLabel(entry), pe.kind);
          breaker.failure(entry.provider, pe.kind);
          log.error("AI REQUEST FAILED:", JSON.stringify({ provider: entry.provider, model: entry.model, kind: pe.kind, ms, error: pe.message.slice(0, 200) }));
          await safeOnCall(deps.onCall, { userId: opts.meta?.userId, purpose: opts.meta?.purpose, provider: entry.provider, model: entry.model, ok: false, ms, error: pe.message });
        }
      }
      if (round + 1 < rounds && (!opts.deadline || opts.deadline - now() > MIN_TIME_FOR_NEW_ATTEMPT_MS + 2000)) await sleep(1500 * (round + 1));
    }
    throw new AiUnavailableError(attempts);
  }

  return {
    generateText,
    callEntry,
    chainFor,
    breaker,
    configured: (agent?: string) => chainFor(agent).length > 0,
  };
}

async function safeOnCall(fn: RouterDeps["onCall"], r: CallRecord): Promise<void> {
  try {
    await fn?.(r);
  } catch {
    // usage statistics must never break a build
  }
}
