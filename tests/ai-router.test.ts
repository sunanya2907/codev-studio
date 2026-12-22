import { describe, expect, it, vi } from "vitest";
import { CircuitBreaker } from "@/lib/ai/breaker";
import { createRouter, type CallRecord } from "@/lib/ai/router";
import { AiNotConfiguredError, AiUnavailableError, ProviderError, type Env, type ProviderAdapter, type ProviderCall, type ProviderErrorKind, type ProviderId } from "@/lib/ai/types";

const OK = (text: string, over: Partial<ProviderCall> = {}): ProviderCall => ({ text, tokensIn: 11, tokensOut: 22, finishReason: "stop", firstTokenMs: 5, truncated: false, ...over });
const fail = (kind: ProviderErrorKind, msg: string = kind) => () => Promise.reject(new ProviderError(msg, kind));

function fakeAdapter(id: ProviderId, ...script: (() => Promise<ProviderCall>)[]) {
  let n = 0;
  const call = vi.fn(async () => script[Math.min(n++, script.length - 1)]());
  const adapter: ProviderAdapter = { id, configured: (e) => !!e[`${id.toUpperCase()}_API_KEY`], call };
  return { adapter, call };
}

const quiet = { log: () => {}, warn: () => {}, error: () => {} } as unknown as Console;
const ROUTING = JSON.stringify({ default: ["gemini:g1", "anthropic:c1", "openai:o1"], frontend: ["anthropic:c1", "gemini:g1"] });
const baseEnv: Env = { GEMINI_API_KEY: "k", ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", AI_ROUTING: ROUTING, AI_MAX_ROUNDS: "1" };

function make(adapters: ProviderAdapter[], env: Env = baseEnv, extra: Partial<Parameters<typeof createRouter>[0]> = {}) {
  const records: CallRecord[] = [];
  let t = 1_000_000;
  const router = createRouter({ adapters, env: () => env, sleep: async () => {}, now: () => t, log: quiet, onCall: (r) => void records.push(r), ...extra });
  return { router, records, advance: (ms: number) => (t += ms) };
}

describe("router failover", () => {
  it("uses the first model when it works", async () => {
    const g = fakeAdapter("gemini", async () => OK("from gemini"));
    const a = fakeAdapter("anthropic", async () => OK("from claude"));
    const { router, records } = make([g.adapter, a.adapter]);
    const r = await router.generateText("p", { meta: { userId: "u1", purpose: "build" } });
    expect(r).toMatchObject({ text: "from gemini", provider: "gemini", model: "g1", tokensIn: 11, tokensOut: 22, truncated: false });
    expect(a.call).not.toHaveBeenCalled();
    expect(records).toEqual([expect.objectContaining({ userId: "u1", purpose: "build", provider: "gemini", model: "g1", ok: true, tokensIn: 11, tokensOut: 22 })]);
  });

  it("fails over to the next provider on a rate limit and records both attempts", async () => {
    const g = fakeAdapter("gemini", fail("quota", "HTTP 429"));
    const a = fakeAdapter("anthropic", async () => OK("claude saved the build"));
    const { router, records } = make([g.adapter, a.adapter]);
    const r = await router.generateText("p");
    expect(r.provider).toBe("anthropic");
    expect(r.attempts.map((x) => [x.provider, x.ok])).toEqual([["gemini", false], ["anthropic", true]]);
    expect(records.map((x) => x.ok)).toEqual([false, true]);
  });

  it("falls through all three providers", async () => {
    const g = fakeAdapter("gemini", fail("overloaded"));
    const a = fakeAdapter("anthropic", fail("server"));
    const o = fakeAdapter("openai", async () => OK("gpt"));
    expect((await make([g.adapter, a.adapter, o.adapter]).router.generateText("p")).provider).toBe("openai");
  });

  it("treats an empty answer as a failure and moves on", async () => {
    const g = fakeAdapter("gemini", async () => OK("   "));
    const a = fakeAdapter("anthropic", async () => OK("real answer"));
    const r = await make([g.adapter, a.adapter]).router.generateText("p");
    expect(r.text).toBe("real answer");
    expect(r.attempts[0].error).toMatch(/Empty response/);
  });

  it("throws AiUnavailableError with every reason when all models fail", async () => {
    const { router } = make([fakeAdapter("gemini", fail("quota", "HTTP 429: gemini quota")).adapter, fakeAdapter("anthropic", fail("auth", "HTTP 401: bad key")).adapter, fakeAdapter("openai", fail("server", "HTTP 500")).adapter]);
    const err = await router.generateText("p").catch((e) => e);
    expect(err).toBeInstanceOf(AiUnavailableError);
    expect(err.reason).toContain("gemini quota");
    expect(err.reason).toContain("bad key");
    expect(err.attempts).toHaveLength(3);
  });

  it("a second round retries only models whose failure can fix itself", async () => {
    const g = fakeAdapter("gemini", fail("overloaded"), async () => OK("gemini recovered"));
    const a = fakeAdapter("anthropic", fail("auth"));
    const o = fakeAdapter("openai", fail("bad_request"));
    const r = await make([g.adapter, a.adapter, o.adapter], { ...baseEnv, AI_MAX_ROUNDS: "2" }).router.generateText("p");
    expect(r.text).toBe("gemini recovered");
    expect(g.call).toHaveBeenCalledTimes(2);
    expect(a.call).toHaveBeenCalledTimes(1);
    expect(o.call).toHaveBeenCalledTimes(1);
  });

  it("an onCall failure never breaks the build", async () => {
    const g = fakeAdapter("gemini", async () => OK("fine"));
    const { router } = make([g.adapter], baseEnv, { onCall: () => { throw new Error("db down"); } });
    expect((await router.generateText("p")).text).toBe("fine");
  });

  it("passes the truncated flag through", async () => {
    const g = fakeAdapter("gemini", async () => OK("cut", { truncated: true }));
    expect((await make([g.adapter]).router.generateText("p")).truncated).toBe(true);
  });
});

describe("routing", () => {
  it("not configured: no keys", async () => {
    const g = fakeAdapter("gemini", async () => OK("x"));
    const { router } = make([g.adapter], { AI_ROUTING: ROUTING });
    await expect(router.generateText("p")).rejects.toBeInstanceOf(AiNotConfiguredError);
    expect(router.configured()).toBe(false);
  });

  it("an agent uses its own chain, others use default", async () => {
    const g = fakeAdapter("gemini", async () => OK("gemini"));
    const a = fakeAdapter("anthropic", async () => OK("claude"));
    const { router } = make([g.adapter, a.adapter]);
    expect((await router.generateText("p", { agent: "frontend" })).provider).toBe("anthropic");
    expect((await router.generateText("p", { agent: "backend" })).provider).toBe("gemini");
    expect(router.chainFor("frontend").map((e) => e.provider)).toEqual(["anthropic", "gemini"]);
  });

  it("skips providers without a key but keeps working", async () => {
    const g = fakeAdapter("gemini", async () => OK("gemini"));
    const a = fakeAdapter("anthropic", async () => OK("claude"));
    const { router } = make([g.adapter, a.adapter], { ANTHROPIC_API_KEY: "k", AI_ROUTING: ROUTING });
    expect((await router.generateText("p")).provider).toBe("anthropic");
  });
});

describe("circuit breaker", () => {
  it("skips a provider after 3 failures, and tries it again after the pause", async () => {
    const g = fakeAdapter("gemini", fail("server"));
    const a = fakeAdapter("anthropic", async () => OK("claude"));
    const { router, advance } = make([g.adapter, a.adapter]);
    for (let i = 0; i < 3; i++) await router.generateText("p");
    expect(g.call).toHaveBeenCalledTimes(3);
    await router.generateText("p"); // gemini is "open": not called
    expect(g.call).toHaveBeenCalledTimes(3);
    advance(61_000);
    await router.generateText("p"); // pause over: one test request
    expect(g.call).toHaveBeenCalledTimes(4);
  });

  it("a rejected key opens the circuit immediately and for a long time", async () => {
    const g = fakeAdapter("gemini", fail("auth"));
    const a = fakeAdapter("anthropic", async () => OK("claude"));
    const { router, advance } = make([g.adapter, a.adapter]);
    await router.generateText("p");
    await router.generateText("p");
    expect(g.call).toHaveBeenCalledTimes(1);
    advance(5 * 60_000);
    await router.generateText("p");
    expect(g.call).toHaveBeenCalledTimes(1);
    advance(6 * 60_000);
    await router.generateText("p");
    expect(g.call).toHaveBeenCalledTimes(2);
  });

  it("when every provider is open it still tries instead of failing blind", async () => {
    const g = fakeAdapter("gemini", fail("server"), async () => OK("back"));
    const { router } = make([g.adapter], { GEMINI_API_KEY: "k", AI_ROUTING: '{"default":["gemini:g1"]}', AI_MAX_ROUNDS: "1" });
    for (let i = 0; i < 3; i++) await router.generateText("p").catch(() => {});
    expect((await router.generateText("p")).text).toBe("back");
  });

  it("wrong model names do not count against the provider", () => {
    const b = new CircuitBreaker(() => 0);
    for (let i = 0; i < 10; i++) b.failure("gemini", "bad_request");
    for (let i = 0; i < 10; i++) b.failure("gemini", "blocked");
    expect(b.allow("gemini")).toBe(true);
  });
});

describe("time limits", () => {
  it("does not start another request when the deadline is close", async () => {
    const g = fakeAdapter("gemini", fail("server"));
    const a = fakeAdapter("anthropic", async () => OK("late"));
    const { router, advance } = make([g.adapter, a.adapter]);
    const deadline = 1_000_000 + 20_000;
    g.call.mockImplementationOnce(async () => { advance(10_000); throw new ProviderError("slow failure", "server"); });
    const err = await router.generateText("p", { deadline }).catch((e) => e);
    expect(err).toBeInstanceOf(AiUnavailableError);
    expect(a.call).not.toHaveBeenCalled();
  });

  it("gives up a request that sends no data (stall) and fails over", async () => {
    const hang: ProviderAdapter = {
      id: "gemini",
      configured: () => true,
      call: ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
    };
    const a = fakeAdapter("anthropic", async () => OK("claude"));
    const { router } = make([hang, a.adapter], { ...baseEnv, AI_STALL_MS: "30" }, { now: Date.now });
    const r = await router.generateText("p");
    expect(r.provider).toBe("anthropic");
    expect(r.attempts[0].error).toMatch(/Timed out \(no data for/);
  });
});

// GEMINI_MAX_OUTPUT_TOKENS / ANTHROPIC_MAX_OUTPUT_TOKENS / OPENAI_MAX_OUTPUT_TOKENS (README, AI providers): the most tokens one answer may
// write. A big frontend part needs more than the default 32768 (Gemini 3.8 Flash allows up to 65536).
describe("output token limit per provider", () => {
  const limitOf = (call: ReturnType<typeof fakeAdapter>["call"]) => (call.mock.calls[0] as unknown as [{ maxTokens: number }])[0].maxTokens;
  const only = (id: ProviderId, extra: Env = {}): Env => ({ ...baseEnv, AI_ROUTING: JSON.stringify({ default: [`${id}:m1`] }), ...extra });

  it("uses the provider's setting when it is set, and 32768 otherwise", async () => {
    for (const id of ["gemini", "anthropic", "openai"] as const) {
      const unset = fakeAdapter(id, async () => OK("x"));
      await make([unset.adapter], only(id)).router.generateText("p");
      expect(limitOf(unset.call)).toBe(32768);
      const set = fakeAdapter(id, async () => OK("x"));
      await make([set.adapter], only(id, { [`${id.toUpperCase()}_MAX_OUTPUT_TOKENS`]: "65536" })).router.generateText("p");
      expect(limitOf(set.call)).toBe(65536);
    }
  });

  it("one provider's setting does not change another's, and a call that asks for its own limit keeps it", async () => {
    const claude = fakeAdapter("anthropic", async () => OK("x"));
    await make([claude.adapter], only("anthropic", { GEMINI_MAX_OUTPUT_TOKENS: "65536" })).router.generateText("p");
    expect(limitOf(claude.call)).toBe(32768);
    const demo = fakeAdapter("gemini", async () => OK("x"));
    await make([demo.adapter], only("gemini", { GEMINI_MAX_OUTPUT_TOKENS: "65536" })).router.generateText("p", { maxOutputTokens: 12000 });
    expect(limitOf(demo.call)).toBe(12000);
  });

  it("ignores a setting that is not a number", async () => {
    const g = fakeAdapter("gemini", async () => OK("x"));
    await make([g.adapter], only("gemini", { GEMINI_MAX_OUTPUT_TOKENS: "lots" })).router.generateText("p");
    expect(limitOf(g.call)).toBe(32768);
  });
});
