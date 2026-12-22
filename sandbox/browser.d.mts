// Types of sandbox/browser.mjs (plain JavaScript, so the sandbox image needs no build step).
import type { Check, JourneySeverity, JourneyStatus } from "./journeys.mjs";

type ProjectFile = { path: string; content: string };
export type Shot = { id: string; route?: string; png: string };
/** A screenshot of a page of a site that passed (JPEG, base64): proof for its documents. */
export type ProofShot = { route: string; title: string; jpg: string };
export const MAX_PROOF: number;
export const MAX_PROOF_CHARS: number;
export function pickProofRoutes(routes: string[]): string[];
export function proofTitle(route: string): string;
export function proofShots(browser: unknown, base: string, routes: string[], opts?: { deadline?: number }): Promise<ProofShot[]>;

export const MAX_SHOTS: number;
export const MAX_SHOT_CHARS: number;
export function pageRoutes(files: ProjectFile[]): string[];
export function usesMarker(files: ProjectFile[], marker: string): boolean;
export function finding(spec: { id: string; title: string; severity: JourneySeverity; status: JourneyStatus; route?: string; evidence?: string; weak?: string[] }): Check;
export function addShot(shots: Shot[], shot: Shot): boolean;
export function fieldValue(d: { label: string; key: string; type: string }, ctx: { email: string; name: string; password: string }): unknown;
export function runBrowser(opts: {
  base: string;
  files: ProjectFile[];
  sql?: ((query: string) => Promise<Record<string, unknown>[]>) | null;
  budgetMs?: number;
}): Promise<{ available: boolean; reason?: string; browser: Check[]; shots: Shot[]; proof: ProofShot[] }>;
