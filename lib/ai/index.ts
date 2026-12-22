import "server-only"; // build fails if a client component ever imports this file
// AI helper. Every AI call in the app goes through generateText().
//
// Providers: Gemini, Claude (Anthropic) and GPT (OpenAI), each behind an adapter (lib/ai/gemini.ts, anthropic.ts, openai.ts).
// The router (lib/ai/router.ts) picks the models for the calling agent (AI_ROUTING, see lib/ai/config.ts), fails over
// to the next provider on errors, and skips a provider that keeps failing (lib/ai/breaker.ts).
import { logAiCall } from "@/lib/activity"; // every call is counted for the admin dashboard (/admin/api)
import { currentCostScope } from "@/lib/cost-scope";
import { anthropicAdapter } from "@/lib/ai/anthropic";
import { entryLabel, parseRouting } from "@/lib/ai/config";
import { geminiAdapter } from "@/lib/ai/gemini";
import { openaiAdapter } from "@/lib/ai/openai";
import { createRouter } from "@/lib/ai/router";
import type { RouteEntry } from "@/lib/ai/types";

export { AiNotConfiguredError, AiUnavailableError } from "@/lib/ai/types";
export type { AiAttempt, AiResult, GenerateOptions, ProviderId, RouteEntry } from "@/lib/ai/types";

const adapters = [geminiAdapter, anthropicAdapter, openaiAdapter];

const router = createRouter({
  adapters,
  env: () => process.env,
  // each call is tied to the build it was made for, when there is one (lib/cost-scope.ts): the cost per build
  onCall: (r) => {
    const scope = currentCostScope();
    return logAiCall({ userId: r.userId, purpose: r.purpose, model: r.model, ok: r.ok, ms: r.ms, error: r.error, tokensIn: r.tokensIn, tokensOut: r.tokensOut, historyId: scope.historyId, jobId: scope.jobId });
  },
});

export const generateText = router.generateText;

/** true when at least one provider has a key (and a model) for the given agent. */
export const aiConfigured = (agent?: string) => router.configured(agent);

/** Ordered "provider:model" list that builds use (admin page). */
export const modelChain = (agent?: string): string[] => router.chainFor(agent).map(entryLabel);

/** The same list as objects, for the health check. */
export const routingChain = (agent?: string): RouteEntry[] => router.chainFor(agent);

/** Problems found in AI_ROUTING (shown on the admin health page). */
export const routingWarnings = (): string[] => parseRouting(process.env.AI_ROUTING).warnings;

/** One tiny request to ONE model (health check): does it exist, does the key work, is there quota, how fast. */
export async function pingEntry(entry: RouteEntry): Promise<{ provider: string; model: string; ok: boolean; ms: number; answer?: string; error?: string; kind?: string }> {
  const t = Date.now();
  try {
    const r = await router.callEntry(entry, "Reply with the single word OK.", { maxOutputTokens: 20, thinkingBudget: 0, attemptTimeoutMs: 25_000 });
    return { provider: entry.provider, model: entry.model, ok: true, ms: Date.now() - t, answer: r.text.slice(0, 40) };
  } catch (e: unknown) {
    const err = e as { message?: string; kind?: string };
    return { provider: entry.provider, model: entry.model, ok: false, ms: Date.now() - t, error: String(err?.message || e).slice(0, 300), kind: err?.kind };
  }
}

export const breakerStatus = () => router.breaker.snapshot();
