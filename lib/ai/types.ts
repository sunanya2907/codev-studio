// Shared types of the AI layer (lib/ai/*). No imports from the app, so everything here is unit-testable.

export type ProviderId = "gemini" | "anthropic" | "openai";
export const PROVIDER_IDS: ProviderId[] = ["gemini", "anthropic", "openai"];

export type Env = Record<string, string | undefined>;

/**
 * JSON from a provider: untrusted, and only probed with ?. and typeof checks. This is the ONE place where it is typed
 * loosely, so the rest of lib/ai stays strictly typed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = any;

export type Attachment = { mimeType: string; data: string }; // base64, no data: prefix

export type GenerateOptions = {
  /** Absolute time (ms since epoch) after which no new attempt is started. */
  deadline?: number;
  /** Max time for ONE request. Default 240s on Vercel, 480s elsewhere (AI_ATTEMPT_TIMEOUT_MS). */
  attemptTimeoutMs?: number;
  /** Thinking tokens for this call (Gemini only; GEMINI_THINKING_BUDGET overrides). Small edits use less. */
  thinkingBudget?: number;
  /** Cap on the answer length (default 32768). Small jobs such as a review can use less. */
  maxOutputTokens?: number;
  /** Images / PDFs sent along with the prompt. */
  attachments?: Attachment[];
  /** Who / what the call is for: only used for the admin usage statistics. */
  meta?: { userId?: string | null; purpose?: string };
  /**
   * Which agent makes the call ("contract", "spec", "frontend", "backend", "database", "repair", "fixer", "qa" ...).
   * Picks the model chain from AI_ROUTING; without it (or without an entry for it) the default chain is used.
   */
  agent?: string;
};

export type RouteEntry = { provider: ProviderId; model: string };

export type AiAttempt = { provider: ProviderId; model: string; ok: boolean; error?: string; ms: number };

export type AiResult = {
  text: string;
  provider: ProviderId;
  model: string;
  attempts: AiAttempt[];
  tokensIn: number;
  tokensOut: number;
  /** The provider stopped because of the output limit: the text may end in the middle of a file. */
  truncated: boolean;
};

/** What one provider call returns. */
export type ProviderCall = {
  text: string;
  tokensIn: number;
  tokensOut: number;
  finishReason: string;
  firstTokenMs: number;
  truncated: boolean;
};

export type ProviderErrorKind =
  | "auth" // key missing / wrong / no permission: will not fix itself
  | "quota" // rate limit or quota used up
  | "overloaded" // provider is busy (503 / 529)
  | "server" // other 5xx
  | "timeout" // no answer in time or no data for too long
  | "network" // connection failed
  | "empty" // the answer had no text
  | "blocked" // refused by the provider's safety system
  | "bad_request" // 400 / 404: wrong model name or unusable request
  | "unknown";

/** Errors worth another try (later, or on another model): the situation can change. */
export const TRANSIENT_KINDS: ReadonlySet<ProviderErrorKind> = new Set(["quota", "overloaded", "server", "timeout", "network", "empty"]);

/** Errors that say something about the PROVIDER being unhealthy (counted by the circuit breaker). */
export const PROVIDER_HEALTH_KINDS: ReadonlySet<ProviderErrorKind> = new Set(["auth", "quota", "overloaded", "server", "timeout", "network"]);

export class ProviderError extends Error {
  constructor(message: string, public kind: ProviderErrorKind, public status?: number) {
    super(message);
    this.name = "ProviderError";
  }
}

export function kindFromStatus(status: number): ProviderErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "quota";
  if (status === 503 || status === 529) return "overloaded";
  if (status >= 500) return "server";
  if (status === 400 || status === 404 || status === 413 || status === 422) return "bad_request";
  return "unknown";
}

export class AiNotConfiguredError extends Error {
  constructor() {
    super("The AI service is not configured. Set GEMINI_API_KEY (or ANTHROPIC_API_KEY / OPENAI_API_KEY + OPENAI_MODEL).");
  }
}

export class AiUnavailableError extends Error {
  reason: string;
  constructor(public attempts: AiAttempt[]) {
    const reason = attempts.map((a) => a.error).filter(Boolean).join("; ");
    // In development the real provider reason is appended so it is visible in the popup too.
    super(
      "The AI service is temporarily unavailable. Please try again in a minute." +
        (process.env.NODE_ENV !== "production" && reason ? ` [Dev: ${reason}]` : "")
    );
    this.reason = reason; // real reason (e.g. "HTTP 429: quota exceeded") for logs / the debug agent
  }
}

/** Everything an adapter needs for ONE request. The router owns timers, retries and failover. */
export type AdapterCall = {
  model: string;
  prompt: string;
  opts: GenerateOptions;
  env: Env;
  fetch: typeof fetch;
  signal: AbortSignal;
  /** Call whenever data arrives: tells the router the request is alive (stall detection). */
  activity: () => void;
  maxTokens: number;
  now: () => number;
};

export type ProviderAdapter = {
  id: ProviderId;
  configured: (env: Env) => boolean;
  call: (c: AdapterCall) => Promise<ProviderCall>;
};
