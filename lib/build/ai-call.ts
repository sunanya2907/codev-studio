// The AI call used by the build pipeline and by single-agent customization: failover and model routing come from
// lib/ai, this adds the "remove the outer code fence" cleanup, remembers which providers answered, and can be stopped.
import type { AiResult, GenerateOptions } from "@/lib/ai/types";

export type GenerateFn = (prompt: string, opts: GenerateOptions) => Promise<AiResult>;
export type CallAI = (prompt: string, extra?: Partial<GenerateOptions>) => Promise<string>;

export class JobAbortedError extends Error {
  constructor() {
    super("The build was stopped because another worker took it over.");
    this.name = "JobAbortedError";
  }
}

export function makeCallAI(deps: {
  generate: GenerateFn;
  deadline: number;
  userId: string;
  purpose: "build" | "customize";
  /** true = stop spending money (the worker lost the job lock). */
  shouldAbort?: () => boolean;
}): { callAI: CallAI; providersUsed: string[] } {
  const providersUsed: string[] = [];

  const callAI: CallAI = async (prompt, extra = {}) => {
    if (deps.shouldAbort?.()) throw new JobAbortedError();
    // Provider failover and per-agent model choice happen inside lib/ai (AI_ROUTING); the agent name picks the chain.
    const result = await deps.generate(prompt, { deadline: deps.deadline, meta: { userId: deps.userId, purpose: deps.purpose }, ...extra });
    if (!providersUsed.includes(result.provider)) providersUsed.push(result.provider);
    let text = result.text.trim();

    // Models often wrap the whole answer in ONE ```lang fence. Remove only that outer wrapper.
    // (The old code stripped every fence, which destroyed the code blocks inside the Markdown spec.)
    const fenceCount = (text.match(/```/g) || []).length;
    if (fenceCount === 2 && text.startsWith("```") && text.endsWith("```")) {
      text = text
        .replace(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?/, "")
        .replace(/\r?\n?```$/, "")
        .trim();
    }
    return text;
  };

  return { callAI, providersUsed };
}
