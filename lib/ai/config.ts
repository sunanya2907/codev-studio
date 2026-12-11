// Which models answer which agent, in which order. Pure functions over an env object (testable, no process.env).
//
//   AI_ROUTING (optional JSON): {"default":["gemini:gemini-3.8-flash","anthropic:claude-sonnet-5-5"],
//                                "frontend":["anthropic:claude-sonnet-5-5","gemini:gemini-3.8-flash"]}
//   Entries are "provider:model". Providers without a key are skipped, so the same setting works on a laptop that has
//   only one key. An agent without its own list uses "default". Without AI_ROUTING a built-in chain is used:
//   Gemini (GEMINI_MODEL, then GEMINI_FALLBACK_MODELS), then Claude (ANTHROPIC_MODEL) and GPT (OPENAI_MODEL) as failover.
import { PROVIDER_IDS, type Env, type ProviderAdapter, type ProviderId, type RouteEntry } from "@/lib/ai/types";

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
export const DEFAULT_GEMINI_FALLBACKS = "gemini-3.7-flash,gemini-3.5-flash";
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";

const envOf = (env: Env, k: string) => env[k]?.trim() || "";

export function parseEntry(raw: unknown): RouteEntry | null {
  let provider = "";
  let model = "";
  if (typeof raw === "string") {
    const i = raw.indexOf(":");
    if (i > 0) {
      provider = raw.slice(0, i).trim().toLowerCase();
      model = raw.slice(i + 1).trim();
    }
  } else if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    provider = String(o.provider || "").trim().toLowerCase();
    model = String(o.model || "").trim();
  }
  if (!PROVIDER_IDS.includes(provider as ProviderId) || !model) return null;
  return { provider: provider as ProviderId, model };
}

export function parseRouting(raw: string | undefined): { routes: Record<string, RouteEntry[]>; warnings: string[] } {
  const routes: Record<string, RouteEntry[]> = {};
  const warnings: string[] = [];
  if (!raw?.trim()) return { routes, warnings };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { routes, warnings: ["AI_ROUTING is not valid JSON and was ignored."] };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { routes, warnings: ["AI_ROUTING must be a JSON object and was ignored."] };
  for (const [agent, list] of Object.entries(json as Record<string, unknown>)) {
    if (!Array.isArray(list)) {
      warnings.push(`AI_ROUTING.${agent} must be a list; ignored.`);
      continue;
    }
    const entries: RouteEntry[] = [];
    for (const item of list) {
      const e = parseEntry(item);
      if (e) entries.push(e);
      else warnings.push(`AI_ROUTING.${agent}: "${typeof item === "string" ? item : JSON.stringify(item)}" is not a valid "provider:model" entry; skipped.`);
    }
    if (entries.length) routes[agent] = entries;
  }
  return { routes, warnings };
}

export function builtinChain(env: Env): RouteEntry[] {
  const out: RouteEntry[] = [];
  const primary = envOf(env, "GEMINI_MODEL") || DEFAULT_GEMINI_MODEL;
  const extra = (envOf(env, "GEMINI_FALLBACK_MODELS") || DEFAULT_GEMINI_FALLBACKS).split(",").map((m) => m.trim()).filter(Boolean);
  for (const model of [primary, ...extra.filter((m) => m !== primary)]) out.push({ provider: "gemini", model });
  out.push({ provider: "anthropic", model: envOf(env, "ANTHROPIC_MODEL") || DEFAULT_ANTHROPIC_MODEL });
  // No built-in GPT model name: model names change, so OPENAI_MODEL must say which one to use.
  if (envOf(env, "OPENAI_MODEL")) out.push({ provider: "openai", model: envOf(env, "OPENAI_MODEL") });
  return out;
}

function unique(list: RouteEntry[]): RouteEntry[] {
  const seen = new Set<string>();
  return list.filter((e) => {
    const k = `${e.provider}:${e.model}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The ordered models for one agent, limited to providers that have a key. */
export function resolveChain(env: Env, agent: string | undefined, adapters: ProviderAdapter[]): RouteEntry[] {
  const ready = new Set(adapters.filter((a) => a.configured(env)).map((a) => a.id));
  const usable = (list: RouteEntry[]) => unique(list.filter((e) => ready.has(e.provider)));
  const { routes } = parseRouting(env.AI_ROUTING);
  const candidates = [agent ? routes[agent] : undefined, routes.default, builtinChain(env)];
  for (const list of candidates) {
    if (!list) continue;
    const chain = usable(list);
    if (chain.length) return chain;
  }
  return [];
}

export const entryLabel = (e: RouteEntry) => `${e.provider}:${e.model}`;
