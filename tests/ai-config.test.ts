import { describe, expect, it } from "vitest";
import { anthropicAdapter } from "@/lib/ai/anthropic";
import { builtinChain, parseEntry, parseRouting, resolveChain } from "@/lib/ai/config";
import { geminiAdapter } from "@/lib/ai/gemini";
import { openaiAdapter } from "@/lib/ai/openai";

const all = [geminiAdapter, anthropicAdapter, openaiAdapter];
const labels = (l: { provider: string; model: string }[]) => l.map((e) => `${e.provider}:${e.model}`);

describe("AI routing config", () => {
  it("parses provider:model entries and objects", () => {
    expect(parseEntry("anthropic:claude-sonnet-5-5")).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(parseEntry({ provider: "OpenAI", model: "gpt-x" })).toEqual({ provider: "openai", model: "gpt-x" });
    expect(parseEntry("gemini:models/x:y")).toEqual({ provider: "gemini", model: "models/x:y" });
    expect(parseEntry("deepseek:x")).toBeNull(); // not a supported provider
    expect(parseEntry("nocolon")).toBeNull();
    expect(parseEntry("gemini:")).toBeNull();
  });

  it("reports bad AI_ROUTING instead of crashing", () => {
    expect(parseRouting("{oops").warnings[0]).toMatch(/not valid JSON/);
    expect(parseRouting("[1]").warnings[0]).toMatch(/must be a JSON object/);
    const r = parseRouting('{"default":["gemini:a","nope:b"],"x":"str"}');
    expect(r.routes.default).toEqual([{ provider: "gemini", model: "a" }]);
    expect(r.warnings).toHaveLength(2);
    expect(parseRouting(undefined)).toEqual({ routes: {}, warnings: [] });
  });

  it("built-in chain: Gemini models, then Claude, then GPT only when OPENAI_MODEL is set", () => {
    expect(labels(builtinChain({}))).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.7-flash", "gemini:gemini-3.5-flash", "anthropic:claude-sonnet-5-5"]);
    const c = builtinChain({ GEMINI_MODEL: "gm", GEMINI_FALLBACK_MODELS: "gm, gf", ANTHROPIC_MODEL: "cm", OPENAI_MODEL: "om" });
    expect(labels(c)).toEqual(["gemini:gm", "gemini:gf", "anthropic:cm", "openai:om"]);
  });

  it("resolves only providers that have a key", () => {
    expect(resolveChain({}, undefined, all)).toEqual([]);
    expect(labels(resolveChain({ GEMINI_API_KEY: "k" }, undefined, all))).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.7-flash", "gemini:gemini-3.5-flash"]);
    expect(labels(resolveChain({ ANTHROPIC_API_KEY: "k" }, undefined, all))).toEqual(["anthropic:claude-sonnet-5-5"]);
    // a GPT key alone is not enough: no model name was given
    expect(resolveChain({ OPENAI_API_KEY: "k" }, undefined, all)).toEqual([]);
  });

  it("an agent route falls back to default when none of its providers has a key", () => {
    const env = { GEMINI_API_KEY: "k", AI_ROUTING: '{"default":["gemini:a"],"fixer":["anthropic:c"]}' };
    expect(labels(resolveChain(env, "fixer", all))).toEqual(["gemini:a"]);
    expect(labels(resolveChain({ ...env, ANTHROPIC_API_KEY: "k" }, "fixer", all))).toEqual(["anthropic:c"]);
  });

  it("removes duplicates", () => {
    expect(labels(resolveChain({ GEMINI_API_KEY: "k", AI_ROUTING: '{"default":["gemini:a","gemini:a","gemini:b"]}' }, undefined, all))).toEqual(["gemini:a", "gemini:b"]);
  });
});
