// Minimal Server-Sent-Events reader shared by the three providers (all of them stream their answer this way).
import { ProviderError, type Loose } from "@/lib/ai/types";

export type SseEvent = { event: string; data: string };

export async function readSse(res: Response, onEvent: (e: SseEvent) => void, activity: () => void): Promise<void> {
  if (!res.body) throw new ProviderError("The provider sent no response body", "network");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const flush = (block: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length) onEvent({ event, data: data.join("\n") });
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    activity();
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) !== -1) {
      flush(buf.slice(0, idx));
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
    }
  }
  if (buf.trim()) flush(buf);
}

/** JSON.parse that returns null for a half-received event instead of throwing. */
export function parseJson(s: string): Loose | null {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** First 280 characters of an error body, whatever shape the provider used. */
export async function errorText(res: Response): Promise<string> {
  const data: Loose = await res.json().catch(() => ({}));
  const msg = data?.error?.message ?? data?.message ?? (typeof data?.error === "string" ? data.error : "");
  return String(msg || "").slice(0, 280);
}
