import { AiUnavailableError, aiConfigured, generateText } from "@/lib/ai";
import { authorizeGateway, json, notConfigured, readJson, refundGateway } from "@/lib/gateway";
import { parseAiInput } from "@/lib/gateway-validate";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// POST { prompt, system? } -> { text }. Short answers only (the real Gemini key stays on this server).
export async function POST(req: Request) {
  if (!aiConfigured()) return notConfigured("The AI service");
  const input = parseAiInput(await readJson(req));
  if (!input.ok) return json({ error: input.error }, input.status);
  const a = await authorizeGateway(req, "ai");
  if (!a.ok) return a.res;
  try {
    const prompt = (input.system ? input.system + "\n\n" : "") + input.prompt;
    const r = await generateText(prompt, { thinkingBudget: 0, maxOutputTokens: 1024, deadline: Date.now() + 45_000, meta: { purpose: "gateway-ai" } });
    return json({ text: r.text.trim().slice(0, 6000) });
  } catch (e) {
    console.error("GATEWAY AI ERROR:", e instanceof AiUnavailableError ? e.reason : e);
    await refundGateway(a.tokenId, "ai");
    return json({ error: "The AI service is busy. Try again in a moment." }, 503);
  }
}
