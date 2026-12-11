// Google Gemini adapter (streamGenerateContent over SSE). Plain REST, no SDK.
// Behaviour is the same as the old lib/ai.ts: thinking budget, "thought" parts are not part of the answer.
import { readSse, parseJson, errorText } from "@/lib/ai/sse";
import { ProviderError, kindFromStatus, type AdapterCall, type ProviderAdapter, type ProviderCall } from "@/lib/ai/types";

const DEFAULT_THINKING_BUDGET = "4096";
const envOf = (env: Record<string, string | undefined>, k: string) => env[k]?.trim() || "";

export const geminiAdapter: ProviderAdapter = {
  id: "gemini",
  configured: (env) => !!envOf(env, "GEMINI_API_KEY"),

  async call(c: AdapterCall): Promise<ProviderCall> {
    const key = envOf(c.env, "GEMINI_API_KEY");
    const baseUrl = envOf(c.env, "GEMINI_BASE_URL") || "https://generativelanguage.googleapis.com";
    // GEMINI_THINKING_BUDGET overrides every budget (0 = off, -1 = dynamic).
    const thinking = envOf(c.env, "GEMINI_THINKING_BUDGET") || (c.opts.thinkingBudget !== undefined ? String(c.opts.thinkingBudget) : DEFAULT_THINKING_BUDGET);
    const generationConfig: Record<string, unknown> = { maxOutputTokens: c.maxTokens };
    if (thinking !== "" && Number.isFinite(Number(thinking))) generationConfig.thinkingConfig = { thinkingBudget: Number(thinking) };

    const started = c.now();
    const res = await c.fetch(`${baseUrl}/v1beta/models/${encodeURIComponent(c.model)}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: c.prompt }, ...(c.opts.attachments ?? []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } }))],
          },
        ],
        generationConfig,
      }),
      signal: c.signal,
    });
    if (!res.ok) throw new ProviderError(`HTTP ${res.status}: ${await errorText(res)}`, kindFromStatus(res.status), res.status);

    let text = "";
    let finishReason = "";
    let blockReason = "";
    let firstTokenMs = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    await readSse(
      res,
      ({ data }) => {
        if (!data || data === "[DONE]") return;
        const j = parseJson(data);
        if (!j) return; // a half-received event
        if (j.error) {
          const code = Number(j.error.code) || 500;
          throw new ProviderError(`HTTP ${code}: ${String(j.error.message || "").slice(0, 280)}`, kindFromStatus(code), code);
        }
        if (j.promptFeedback?.blockReason) blockReason = String(j.promptFeedback.blockReason);
        const um = j.usageMetadata;
        if (um) {
          tokensIn = Number(um.promptTokenCount) || tokensIn;
          tokensOut = (Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0) || tokensOut;
        }
        const cand = j.candidates?.[0];
        if (cand?.finishReason) finishReason = String(cand.finishReason);
        for (const p of cand?.content?.parts ?? []) {
          if (typeof p?.text === "string" && !p?.thought) {
            if (!firstTokenMs) firstTokenMs = c.now() - started;
            text += p.text;
          }
        }
      },
      c.activity
    );

    if (blockReason && !text.trim()) throw new ProviderError(`Blocked: ${blockReason}`, "blocked");
    return { text, tokensIn, tokensOut, finishReason, firstTokenMs, truncated: finishReason === "MAX_TOKENS" };
  },
};
