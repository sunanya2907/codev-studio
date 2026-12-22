// What a build costs Build_Core: AI tokens (per model, at the price on the day of the call) and sandbox time (Cloud Run
// vCPU and memory seconds). Pure functions over plain records, so the admin page, the benchmark and the tests share them.
// These are ESTIMATES from list prices: free tiers, discounts, taxes and cached-input rates are not taken off, so the real
// bill is the same or lower. Failed AI calls count no tokens (the providers report none).

export type Env = Record<string, string | undefined>;

/** USD per 1 million tokens. `from` (YYYY-MM-DD, UTC) = the price applies from that day on; the newest one that started wins. */
export type ModelPrice = { model: string; in: number; out: number; from?: string };

// List prices checked on 2026-12-21. Gemini 3.8 / 3.7 Flash: introductory price until 2026-12-31, standard from 2027-01-01.
// A model that is not here (or in AI_PRICES) is shown as "price unknown": its tokens are counted, its cost is not guessed.
export const DEFAULT_PRICES: ModelPrice[] = [
  { model: "gemini-3.8-flash", in: 0.75, out: 3.75 },
  { model: "gemini-3.8-flash", in: 1.5, out: 7.5, from: "2027-01-01" },
  { model: "gemini-3.7-flash", in: 0.75, out: 3.75 },
  { model: "gemini-3.7-flash", in: 1.5, out: 7.5, from: "2027-01-01" },
  { model: "claude-sonnet-5-5", in: 2, out: 10 },
];

/** AI_PRICES (optional JSON) adds or replaces prices: {"gemini-3.5-flash":{"in":0.5,"out":3},"gpt-6-sol":{"in":2,"out":10}}. */
export function priceTable(env: Env = {}): { prices: ModelPrice[]; warnings: string[] } {
  const raw = env.AI_PRICES?.trim();
  if (!raw) return { prices: DEFAULT_PRICES, warnings: [] };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { prices: DEFAULT_PRICES, warnings: ["AI_PRICES is not valid JSON and was ignored."] };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { prices: DEFAULT_PRICES, warnings: ["AI_PRICES must be a JSON object and was ignored."] };
  const warnings: string[] = [];
  const own: ModelPrice[] = [];
  for (const [model, v] of Object.entries(json as Record<string, unknown>)) {
    const p = v as { in?: unknown; out?: unknown };
    if (typeof p?.in !== "number" || typeof p?.out !== "number" || p.in < 0 || p.out < 0) {
      warnings.push(`AI_PRICES.${model} needs numbers "in" and "out" (USD per 1M tokens); ignored.`);
      continue;
    }
    own.push({ model, in: p.in, out: p.out });
  }
  // an own price replaces every default price of that model (all dates)
  const mine = new Set(own.map((p) => p.model));
  return { prices: [...DEFAULT_PRICES.filter((p) => !mine.has(p.model)), ...own], warnings };
}

/** The price of `model` on `at`, or null when it is not known. */
export function priceFor(model: string, at: Date, prices: ModelPrice[]): { in: number; out: number } | null {
  const day = at.toISOString().slice(0, 10);
  const candidates = prices.filter((p) => p.model === model && (!p.from || p.from <= day));
  if (!candidates.length) return null;
  candidates.sort((a, b) => (a.from ?? "").localeCompare(b.from ?? ""));
  const p = candidates[candidates.length - 1];
  return { in: p.in, out: p.out };
}

/** Sandbox price per second. Cloud Run: the job's vCPUs and memory (sandbox/README.md creates it with 4 vCPU, 8 GiB). */
export function sandboxPricePerSecond(mode: string, env: Env = {}): number {
  const num = (k: string, d: number) => {
    const v = Number(env[k]);
    return Number.isFinite(v) && v >= 0 && env[k]?.trim() ? v : d;
  };
  if (mode === "cloudrun") {
    return num("SANDBOX_VCPU", 4) * num("SANDBOX_PRICE_VCPU_SECOND", 0.000018) + num("SANDBOX_MEMORY_GIB", 8) * num("SANDBOX_PRICE_GIB_SECOND", 0.000002);
  }
  return num("SANDBOX_LOCAL_COST_PER_MINUTE", 0) / 60; // local: the worker's own machine (0 unless you set a price)
}

export type AiCallRecord = { model: string; ok: boolean; tokensIn: number; tokensOut: number; ms: number; createdAt: Date };
export type SandboxRecord = { mode: string; ms: number; ok: boolean; createdAt: Date };

export type CostSummary = {
  ai: { calls: number; failed: number; tokensIn: number; tokensOut: number; usd: number; unpricedModels: string[]; unpricedTokens: number };
  sandbox: { runs: number; failed: number; ms: number; usd: number };
  /** AI + sandbox. When some models have no price, this is the cost of the priced part only (see ai.unpricedModels). */
  totalUsd: number;
  byModel: { model: string; calls: number; tokensIn: number; tokensOut: number; usd: number | null }[];
};

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function summarizeCosts(calls: AiCallRecord[], runs: SandboxRecord[], env: Env = {}): CostSummary {
  const { prices } = priceTable(env);
  const byModel = new Map<string, { model: string; calls: number; tokensIn: number; tokensOut: number; usd: number | null }>();
  let usd = 0;
  let unpricedTokens = 0;
  for (const c of calls) {
    const m = byModel.get(c.model) ?? { model: c.model, calls: 0, tokensIn: 0, tokensOut: 0, usd: 0 };
    m.calls++;
    m.tokensIn += c.tokensIn;
    m.tokensOut += c.tokensOut;
    const p = priceFor(c.model, c.createdAt, prices);
    if (p) {
      const cost = (c.tokensIn * p.in + c.tokensOut * p.out) / 1e6;
      usd += cost;
      if (m.usd !== null) m.usd += cost;
    } else if (c.tokensIn + c.tokensOut > 0) {
      m.usd = null;
      unpricedTokens += c.tokensIn + c.tokensOut;
    }
    byModel.set(c.model, m);
  }
  let sandboxUsd = 0;
  for (const r of runs) sandboxUsd += (r.ms / 1000) * sandboxPricePerSecond(r.mode, env);
  const models = [...byModel.values()].map((m) => ({ ...m, usd: m.usd === null ? null : round6(m.usd) })).sort((a, b) => b.tokensOut - a.tokensOut);
  return {
    ai: {
      calls: calls.length,
      failed: calls.filter((c) => !c.ok).length,
      tokensIn: calls.reduce((s, c) => s + c.tokensIn, 0),
      tokensOut: calls.reduce((s, c) => s + c.tokensOut, 0),
      usd: round6(usd),
      unpricedModels: models.filter((m) => m.usd === null).map((m) => m.model),
      unpricedTokens,
    },
    sandbox: { runs: runs.length, failed: runs.filter((r) => !r.ok).length, ms: runs.reduce((s, r) => s + r.ms, 0), usd: round6(sandboxUsd) },
    totalUsd: round6(usd + sandboxUsd),
    byModel: models,
  };
}

/** "$0.0421" style, enough digits to see a cent split across many builds. */
export const usdText = (n: number) => (n === 0 ? "$0" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(n < 1 ? 3 : 2)}`);
