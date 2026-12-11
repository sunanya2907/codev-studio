import { describe, expect, it } from "vitest";
import { anthropicAdapter } from "@/lib/ai/anthropic";
import { geminiAdapter } from "@/lib/ai/gemini";
import { openaiAdapter } from "@/lib/ai/openai";
import { ProviderError } from "@/lib/ai/types";
import { ctx, fakeFetch, json, sse } from "./helpers";

const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

describe("gemini adapter", () => {
  it("joins streamed text, drops thought parts, reads usage", async () => {
    const body = [
      ev({ candidates: [{ content: { parts: [{ text: "plan...", thought: true }, { text: "Hel" }] } }] }),
      ev({ candidates: [{ content: { parts: [{ text: "lo" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 } }),
    ].join("");
    // split in the middle of an event on purpose
    const f = fakeFetch(sse([body.slice(0, 40), body.slice(40)]));
    const r = await geminiAdapter.call(ctx({ fetch: f.fetch }, { thinkingBudget: 0, attachments: [{ mimeType: "image/png", data: "AAA" }] }));
    expect(r.text).toBe("Hello");
    expect(r).toMatchObject({ tokensIn: 10, tokensOut: 12, finishReason: "STOP", truncated: false });
    expect(f.calls[0].url).toContain("models/m1:streamGenerateContent?alt=sse");
    expect((f.calls[0].init.headers as any)["x-goog-api-key"]).toBe("gk");
    expect(f.calls[0].body.generationConfig).toEqual({ maxOutputTokens: 1000, thinkingConfig: { thinkingBudget: 0 } });
    expect(f.calls[0].body.contents[0].parts[1].inlineData).toEqual({ mimeType: "image/png", data: "AAA" });
  });

  it("flags a cut-off answer", async () => {
    const f = fakeFetch(sse([ev({ candidates: [{ content: { parts: [{ text: "partial" }] }, finishReason: "MAX_TOKENS" }] })]));
    expect((await geminiAdapter.call(ctx({ fetch: f.fetch }))).truncated).toBe(true);
  });

  it("maps HTTP errors to kinds", async () => {
    const f429 = fakeFetch(json({ error: { message: "quota used up" } }, 429));
    await expect(geminiAdapter.call(ctx({ fetch: f429.fetch }))).rejects.toMatchObject({ kind: "quota", status: 429 });
    const f404 = fakeFetch(json({ error: { message: "model not found" } }, 404));
    await expect(geminiAdapter.call(ctx({ fetch: f404.fetch }))).rejects.toMatchObject({ kind: "bad_request" });
    const f503 = fakeFetch(json({ error: { message: "busy" } }, 503));
    await expect(geminiAdapter.call(ctx({ fetch: f503.fetch }))).rejects.toMatchObject({ kind: "overloaded" });
  });

  it("reports a blocked prompt", async () => {
    const f = fakeFetch(sse([ev({ promptFeedback: { blockReason: "SAFETY" } })]));
    await expect(geminiAdapter.call(ctx({ fetch: f.fetch }))).rejects.toMatchObject({ kind: "blocked" });
  });

  it("is configured only with a key", () => {
    expect(geminiAdapter.configured({})).toBe(false);
    expect(geminiAdapter.configured({ GEMINI_API_KEY: " k " })).toBe(true);
  });
});

describe("anthropic adapter", () => {
  const stream = (extra: string[] = []) => [
    "event: message_start\n" + ev({ type: "message_start", message: { usage: { input_tokens: 21, output_tokens: 1 } } }),
    "event: content_block_delta\n" + ev({ type: "content_block_delta", delta: { type: "text_delta", text: "Hi " } }),
    "event: content_block_delta\n" + ev({ type: "content_block_delta", delta: { type: "text_delta", text: "there" } }),
    ...extra,
    "event: message_delta\n" + ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }),
  ];

  it("streams text and sends the right request", async () => {
    const f = fakeFetch(sse(stream()));
    const r = await anthropicAdapter.call(
      ctx({ fetch: f.fetch, model: "claude-x", maxTokens: 500 }, { attachments: [{ mimeType: "application/pdf", data: "PDF" }, { mimeType: "image/jpeg", data: "IMG" }, { mimeType: "text/plain", data: "skip" }] })
    );
    expect(r).toMatchObject({ text: "Hi there", tokensIn: 21, tokensOut: 9, finishReason: "end_turn", truncated: false });
    const c = f.calls[0];
    expect(c.url).toBe("https://api.anthropic.com/v1/messages");
    expect((c.init.headers as any)["x-api-key"]).toBe("ak");
    expect((c.init.headers as any)["anthropic-version"]).toBe("2023-06-01");
    expect(c.body).toMatchObject({ model: "claude-x", max_tokens: 500, stream: true });
    const types = c.body.messages[0].content.map((b: any) => b.type);
    expect(types).toEqual(["document", "image", "text"]); // text/plain attachment skipped, prompt last
  });

  it("turns an in-stream overloaded error into a transient failure", async () => {
    const f = fakeFetch(sse(stream(["event: error\n" + ev({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })])));
    await expect(anthropicAdapter.call(ctx({ fetch: f.fetch }))).rejects.toMatchObject({ kind: "overloaded" });
  });

  it("maps a rejected key to auth and flags max_tokens", async () => {
    const bad = fakeFetch(json({ error: { message: "invalid x-api-key" } }, 401));
    await expect(anthropicAdapter.call(ctx({ fetch: bad.fetch }))).rejects.toMatchObject({ kind: "auth" });
    const cut = fakeFetch(sse(["event: content_block_delta\n" + ev({ type: "content_block_delta", delta: { type: "text_delta", text: "x" } }), "event: message_delta\n" + ev({ type: "message_delta", delta: { stop_reason: "max_tokens" } })]));
    expect((await anthropicAdapter.call(ctx({ fetch: cut.fetch }))).truncated).toBe(true);
  });

  it("honours ANTHROPIC_BASE_URL", async () => {
    const f = fakeFetch(sse(stream()));
    await anthropicAdapter.call(ctx({ fetch: f.fetch, env: { ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "https://proxy.example/" } }));
    expect(f.calls[0].url).toBe("https://proxy.example/v1/messages");
  });
});

describe("openai adapter", () => {
  const chunks = [
    ev({ choices: [{ delta: { role: "assistant", content: "" } }] }),
    ev({ choices: [{ delta: { content: "Hel" } }] }),
    ev({ choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] }),
    ev({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 4 } }),
    "data: [DONE]\n\n",
  ];

  it("streams text, reads usage, sends the right request", async () => {
    const f = fakeFetch(sse(chunks));
    const r = await openaiAdapter.call(ctx({ fetch: f.fetch, model: "gpt-x", maxTokens: 321 }, { attachments: [{ mimeType: "image/png", data: "IMG" }, { mimeType: "application/pdf", data: "PDF" }] }));
    expect(r).toMatchObject({ text: "Hello", tokensIn: 30, tokensOut: 4, finishReason: "stop", truncated: false });
    const c = f.calls[0];
    expect(c.url).toBe("https://api.openai.com/v1/chat/completions");
    expect((c.init.headers as any).authorization).toBe("Bearer ok");
    expect(c.body).toMatchObject({ model: "gpt-x", stream: true, max_completion_tokens: 321, stream_options: { include_usage: true } });
    const parts = c.body.messages[0].content;
    expect(parts.map((p: any) => p.type)).toEqual(["image_url", "file", "text"]);
    expect(parts[0].image_url.url).toBe("data:image/png;base64,IMG");
  });

  it("sends a plain string when there are no attachments", async () => {
    const f = fakeFetch(sse(chunks));
    await openaiAdapter.call(ctx({ fetch: f.fetch }));
    expect(f.calls[0].body.messages[0].content).toBe("hello");
  });

  it("flags length cut-offs, blocked content and HTTP errors", async () => {
    const cut = fakeFetch(sse([ev({ choices: [{ delta: { content: "abc" }, finish_reason: "length" }] })]));
    expect((await openaiAdapter.call(ctx({ fetch: cut.fetch }))).truncated).toBe(true);
    const blocked = fakeFetch(sse([ev({ choices: [{ delta: {}, finish_reason: "content_filter" }] })]));
    await expect(openaiAdapter.call(ctx({ fetch: blocked.fetch }))).rejects.toMatchObject({ kind: "blocked" });
    const rl = fakeFetch(json({ error: { message: "rate limited" } }, 429));
    const err = await openaiAdapter.call(ctx({ fetch: rl.fetch })).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe("quota");
  });
});
