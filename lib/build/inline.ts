import "server-only";
// Development convenience: run the build worker INSIDE the Next.js server process, so `npm run dev` works without a second
// terminal. In production the worker is a separate process (npm run worker) and this stays off unless INLINE_WORKER=1.
// (Not for serverless hosts like Vercel: a function is frozen after its response, so the loop would stop.)
import { createRealWorker } from "@/lib/build/worker-deps";

export const inlineWorkerEnabled = () => process.env.INLINE_WORKER === "1" || (process.env.NODE_ENV !== "production" && process.env.INLINE_WORKER !== "0");

const g = globalThis as unknown as { __buildCoreInlineWorker?: ReturnType<typeof createRealWorker> };

/** Starts the in-process worker once and waits until it has announced itself, so the "is a worker alive?" check passes. */
export async function ensureInlineWorker(): Promise<void> {
  if (g.__buildCoreInlineWorker) return;
  const w = createRealWorker({ info: "inline (dev)" });
  g.__buildCoreInlineWorker = w;
  await w.tick();
  w.start();
}
