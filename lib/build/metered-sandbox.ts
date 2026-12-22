// Times every sandbox run and records it with the build it was for (lib/cost-scope.ts), so the sandbox time per build
// can be priced (lib/costs.ts). The wrapped sandbox behaves exactly like the original: same report, same errors.
import type { Sandbox } from "@/lib/build/verify-types";
import { currentCostScope, type CostScope } from "@/lib/cost-scope";

export type SandboxRunRecord = { mode: string; ms: number; ok: boolean; error?: string; scope: CostScope };

export function meterSandbox(sandbox: Sandbox, mode: string, record: (r: SandboxRunRecord) => void | Promise<void>, now: () => number = Date.now): Sandbox {
  const save = async (r: SandboxRunRecord) => {
    try {
      await record(r);
    } catch {
      // cost tracking must never break a build
    }
  };
  return {
    name: sandbox.name,
    requiresDatabase: sandbox.requiresDatabase,
    async verify(input) {
      const scope = currentCostScope();
      const t0 = now();
      try {
        const report = await sandbox.verify(input);
        await save({ mode, ms: now() - t0, ok: true, scope });
        return report;
      } catch (err) {
        await save({ mode, ms: now() - t0, ok: false, error: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500), scope });
        throw err;
      }
    },
  };
}
