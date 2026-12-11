// Anthropic (Claude) adapter: Messages API, streamed. Plain REST, no SDK.
// Extended thinking is NOT used (GenerateOptions.thinkingBudget is a Gemini setting); the router's per-agent
// routing decides which model writes what.
import { readSse, parseJson, errorText } from "@/lib/ai/sse";
import { ProviderError, kindFromStatus, type Loose, type AdapterCall, type ProviderAdapter, type ProviderCall } from "@/lib/ai/types";

const envOf = (env: Record<string, string | undefined>, k: string) => env[k]?.trim() || "";

function contentBlocks(c: AdapterCall) {
  const blocks: Loose[] = [];
  for (const a of c.opts.attachments ?? []) {
    if (a.mimeType.startsWith("image/")) blocks.push({ type: "image", source: { type: "base64", media_type: a.mimeType, data: a.data } });
    else if (a.mimeType === "application/pdf") blocks.push({ type: "document", source: { type: "base64", media_type: a.mimeType, data: a.data } });
    // other types cannot be sent to Claude as a file: they are skipped (the callers only send images and PDFs)
  }
  blocks.push({ type: "text", text: c.prompt });
  return blocks;
}

export const anthropicAdapter: ProviderAdapter = {
  id: "anthropic",
  configured: (env) => !!envOf(env, "ANTHROPIC_API_KEY"),

  async call(c: AdapterCall): Promise<ProviderCall> {
    const baseUrl = (envOf(c.env, "ANTHROPIC_BASE_URL") || "https://api.anthropic.com").replace(/\/+$/, "");
    const started = c.now();
    const res = await c.fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": envOf(c.env, "ANTHROPIC_API_KEY"),
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: c.model,
        max_tokens: c.maxTokens,
        stream: true,
        messages: [{ role: "user", content: contentBlocks(c) }],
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
      ({ event, data }) => {
        const j = parseJson(data);
        if (!j) return;
        const type = j.type || event;
        if (type === "message_start") {
          const u = j.message?.usage;
          tokensIn = (Number(u?.input_tokens) || 0) + (Number(u?.cache_creation_input_tokens) || 0) + (Number(u?.cache_read_input_tokens) || 0) || tokensIn;
          tokensOut = Number(u?.output_tokens) || tokensOut;
        } else if (type === "content_block_delta") {
          if (j.delta?.type === "text_delta" && typeof j.delta.text === "string") {
            if (!firstTokenMs) firstTokenMs = c.now() - started;
            text += j.delta.text;
          }
        } else if (type === "message_delta") {
          if (j.delta?.stop_reason) finishReason = String(j.delta.stop_reason);
          if (j.usage?.output_tokens) tokensOut = Number(j.usage.output_tokens) || tokensOut;
        } else if (type === "error") {
          // "overloaded_error" arrives as an event inside an HTTP 200 stream
          const et = String(j.error?.type || "");
          const kind = et === "overloaded_error" ? "overloaded" : et === "rate_limit_error" ? "quota" : et === "authentication_error" || et === "permission_error" ? "auth" : et === "invalid_request_error" ? "bad_request" : "server";
          throw new ProviderError(`${et || "error"}: ${String(j.error?.message || "").slice(0, 280)}`, kind);
        }
      },
      c.activity
    );

    if (finishReason === "refusal" && !text.trim()) throw new ProviderError("Blocked: the model refused the request", "blocked");
    return { text, tokensIn, tokensOut, finishReason, firstTokenMs, truncated: finishReason === "max_tokens" };
  },
};
