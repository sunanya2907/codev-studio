import { describe, expect, it } from "vitest";
import { AiNotConfiguredError } from "@/lib/ai/types";
import { FRONTEND_PART_ATTEMPTS, runBuildPipeline } from "@/lib/build/pipeline";
import { CONTRACT, SCHEMA, scriptedAI, type Script } from "./fixtures/scripted-ai";
import { applyBlockSchema, blockById } from "@/lib/blocks";
import { industryById } from "@/lib/industries";

const quiet = { log: () => {}, error: () => {} };
const run = (tier: string, script: Script = {}, extra: { timeLeftMs?: number } = {}) => {
  const ai = scriptedAI(script);
  const events: Record<string, unknown>[] = [];
  const t0 = Date.now();
  const promise = runBuildPipeline(
    { buildId: "b1", prompt: "a corner shop with products, cart and admin", tier, deadline: t0 + (extra.timeLeftMs ?? 40 * 60_000) },
    { callAI: ai.callAI, emit: (e) => events.push(e), log: quiet, sleep: async () => {} }
  );
  return { ai, events, promise };
};
const agentEvents = (events: Record<string, unknown>[], agent: string) => events.filter((e) => e.type === "agent" && e.agent === agent).map((e) => e.status);

describe("paid build", () => {
  it("writes the FULL frontend (3 parts), backend, database and SRS", async () => {
    const { ai, events, promise } = run("STANDARD");
    const r = await promise;
    expect(ai.prompts.filter((p) => p.agent === "frontend").map((p) => p.part).sort()).toEqual([1, 2, 3]);
    for (const p of ["app/page.tsx", "app/dashboard/page.tsx", "app/admin/page.tsx", "app/login/page.tsx"]) expect(r.frontend).toContain(`=== FILE: ${p} ===`);
    expect(r.frontend).toContain("components/AuthShell.tsx"); // injected by code, not by the AI
    expect(r.backend).toContain("app/api/items/route.ts");
    expect(r.backend).toContain("lib/session.ts"); // secure session injected by code
    // a shop (industry template "shop") gets payments and notifications: tested code and its tables, written by code (lib/blocks)
    expect(industryById("shop").blocks).toEqual(["payments", "notifications"]);
    expect(r.database).toBe(applyBlockSchema(SCHEMA, [blockById("payments"), blockById("notifications")]));
    expect(ai.prompts.filter((p) => p.agent === "contract")).toHaveLength(2); // one more try for the shop template's missing parts
    for (const p of ["lib/payments.ts", "app/api/webhooks/razorpay/route.ts", "app/api/webhooks/stripe/route.ts", "INTEGRATIONS.md"]) expect(r.backend).toContain(`=== FILE: ${p} ===`);
    expect(r.frontend).toContain("=== FILE: components/PayButton.tsx ===");
    expect(ai.prompts.find((p) => p.agent === "backend")?.prompt).toContain('import { startPayment, siteOrigin } from "@/lib/payments"');
    expect(r.spec).toContain("Corner Shop");
    expect(r).toMatchObject({ qaPending: true, flowPending: true });
    expect(agentEvents(events, "frontend")).toEqual(["start", "done"]);
    expect(agentEvents(events, "spec")[0]).toBe("start");
    expect(agentEvents(events, "spec").at(-1)).toBe("done");
    expect(agentEvents(events, "backend")).toEqual(["start", "done"]);
    expect(agentEvents(events, "database")).toEqual(["start", "done"]);
  });

  it("retries a failed frontend part and still delivers the full site", async () => {
    // only the FIRST attempt of part 2 fails (calls 1 to 3 are the first round); the normal answer is used afterwards
    const { ai, events, promise } = run("STANDARD", { frontend: (n, prompt) => (/engineer 2 of 3/.test(prompt) && n <= 3 ? new Error("HTTP 503") : undefined) });
    const r = await promise;
    expect(r.frontend).toContain("app/dashboard/page.tsx");
    expect(agentEvents(events, "frontend")).toContain("retry");
    expect(ai.prompts.filter((p) => p.agent === "frontend" && p.part === 2).length).toBeGreaterThan(1);
  });

  it("FAILS instead of silently shipping a smaller site when a part never works", async () => {
    const { ai, promise } = run("STANDARD", { frontend: (_n, prompt) => (/engineer 3 of 3/.test(prompt) ? new Error("HTTP 500") : undefined) });
    await expect(promise).rejects.toThrow(/part 3 \(admin pages\) could not be written after 3 tries/);
    expect(ai.prompts.filter((p) => p.agent === "frontend" && p.part === 3)).toHaveLength(FRONTEND_PART_ATTEMPTS);
    expect(ai.prompts.some((p) => p.agent === "frontend" && p.part === undefined)).toBe(false); // no compact fallback
    expect(ai.prompts.filter((p) => p.agent === "frontend" && p.part === 1)).toHaveLength(1); // parts that worked are not regenerated
  });

  it("does not start another round of a part when time is nearly out", async () => {
    const { ai, promise } = run("STANDARD", { frontend: (_n, prompt) => (/engineer 2 of 3/.test(prompt) ? new Error("HTTP 500") : undefined) }, { timeLeftMs: 60_000 });
    await expect(promise).rejects.toThrow(/part 2/);
    expect(ai.prompts.filter((p) => p.agent === "frontend" && p.part === 2)).toHaveLength(1);
  });

  it("an unconfigured AI is reported as such (not retried)", async () => {
    const { promise } = run("STANDARD", { contract: () => new AiNotConfiguredError() });
    await expect(promise).rejects.toBeInstanceOf(AiNotConfiguredError);
  });

  it("a failing SRS does not fail the build: the contract becomes the SRS, with a warning", async () => {
    const { ai, promise } = run("STANDARD", { spec: () => "too short" });
    const r = await promise;
    expect(ai.calls.spec).toBeGreaterThanOrEqual(2); // it was retried first
    expect(r.spec).toBe(CONTRACT);
    expect(r.warnings.join(" ")).toMatch(/full requirements document could not be written/);
  });

  it("re-runs one failed agent once (rate limit on one of the parallel calls)", async () => {
    const { ai, promise } = run("STANDARD", { database: (n) => (n === 1 ? new Error("HTTP 429") : SCHEMA) });
    const r = await promise;
    expect(r.database).toContain("model Item");
    expect(ai.calls.database).toBe(2);
  });
});

describe("free build (live preview only)", () => {
  it("builds the COMPACT frontend in one call and locks the rest", async () => {
    const { ai, events, promise } = run("FREE");
    const r = await promise;
    expect(ai.prompts.filter((p) => p.agent === "frontend").map(({ agent, part }) => ({ agent, part }))).toEqual([{ agent: "frontend", part: undefined }]);
    expect(ai.calls.backend ?? 0).toBe(0);
    expect(ai.calls.database ?? 0).toBe(0);
    expect(r.backend).toMatch(/^\/\/ Locked on Free Plan/);
    expect(r.database).toMatch(/^\/\/ Locked on Free Plan/);
    expect(r.frontend).toContain("app/page.tsx");
    expect(r).toMatchObject({ qaPending: false, flowPending: false });
    expect(agentEvents(events, "spec")).toEqual(["start", "done"]);
  });
});
