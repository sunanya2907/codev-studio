// OpenAI (GPT) adapter: Chat Completions, streamed. Plain REST, no SDK.
// OPENAI_BASE_URL also lets this adapter talk to any OpenAI-compatible endpoint (a proxy, Azure's compatible route ...).
import { readSse, parseJson, errorText } from "@/lib/ai/sse";
import { ProviderError, kindFromStatus, type Loose, type AdapterCall, type ProviderAdapter, type ProviderCall } from "@/lib/ai/types";

const envOf = (env: Record<string, string | undefined>, k: string) => env[k]?.trim() || "";

function userContent(c: AdapterCall): string | Loose[] {
  const atts = c.opts.attachments ?? [];
  if (!atts.length) return c.prompt;
  const parts: Loose[] = [];
  for (const a of atts) {
    if (a.mimeType.startsWith("image/")) parts.push({ type: "image_url", image_url: { url: `data:${a.mimeType};base64,${a.data}` } });
    else if (a.mimeType === "application/pdf") parts.push({ type: "file", file: { filename: "attachment.pdf", file_data: `data:application/pdf;base64,${a.data}` } });
  }
  parts.push({ type: "text", text: c.prompt });
  return parts;
}

export const openaiAdapter: ProviderAdapter = {
  id: "openai",
  configured: (env) => !!envOf(env, "OPENAI_API_KEY"),

  async call(c: AdapterCall): Promise<ProviderCall> {
    const baseUrl = (envOf(c.env, "OPENAI_BASE_URL") || "https://api.openai.com").replace(/\/+$/, "");
    const started = c.now();
    const res = await c.fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${envOf(c.env, "OPENAI_API_KEY")}` },
      body: JSON.stringify({
        model: c.model,
        stream: true,
        stream_options: { include_usage: true },
        max_completion_tokens: c.maxTokens,
        messages: [{ role: "user", content: userContent(c) }],
      }),
      signal: c.signal,
    });
    if (!res.ok) throw new ProviderError(`HTTP ${res.status}: ${await errorText(res)}`, kindFromStatus(res.status), res.status);

    let text = "";
    let finishReason = "";
    let firstTokenMs = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    await readSse(
      res,
      ({ data }) => {
        if (!data || data === "[DONE]") return;
        const j = parseJson(data);
        if (!j) return;
        if (j.error) {
          const code = Number(j.error.code) || 500;
          throw new ProviderError(`${String(j.error.type || "error")}: ${String(j.error.message || "").slice(0, 280)}`, kindFromStatus(code >= 400 && code < 600 ? code : 500));
        }
        if (j.usage) {
          tokensIn = Number(j.usage.prompt_tokens) || tokensIn;
          tokensOut = Number(j.usage.completion_tokens) || tokensOut;
        }
        const ch = j.choices?.[0];
        if (ch?.finish_reason) finishReason = String(ch.finish_reason);
        const piece = ch?.delta?.content;
        if (typeof piece === "string" && piece) {
          if (!firstTokenMs) firstTokenMs = c.now() - started;
          text += piece;
        }
      },
      c.activity
    );

    if (finishReason === "content_filter" && !text.trim()) throw new ProviderError("Blocked: content filter", "blocked");
    return { text, tokensIn, tokensOut, finishReason, firstTokenMs, truncated: finishReason === "length" };
  },
};
