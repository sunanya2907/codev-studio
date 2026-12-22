// Which build the current work belongs to. The worker runs each job inside withCostScope(), and Node carries the scope
// through every await, so each AI call and sandbox run made for that job is recorded with its build and job id without
// passing ids through every function (lib/ai/index.ts, lib/build/metered-sandbox.ts). Web routes that work on one build
// (QA review, flow, missing pages, customizations) do the same. Outside a scope the records simply carry no build.
import { AsyncLocalStorage } from "node:async_hooks";

export type CostScope = { historyId?: string | null; jobId?: string | null };

const store = new AsyncLocalStorage<CostScope>();

export function withCostScope<T>(scope: CostScope, fn: () => T): T {
  return store.run({ ...store.getStore(), ...scope }, fn);
}

export const currentCostScope = (): CostScope => store.getStore() ?? {};

/**
 * Tags the rest of the CURRENT request (a web route working on one build) with that build: every later await in the same
 * request inherits it, and other requests are not affected. Call it AFTER the handler's first await (the routes read the body
 * first): before any await it would also tag the caller. Inside a worker job use withCostScope instead.
 */
export function enterCostScope(scope: CostScope): void {
  store.enterWith({ ...store.getStore(), ...scope });
}
