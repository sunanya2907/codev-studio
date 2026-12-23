// Types of sandbox/journeys.mjs (plain JavaScript, so it can ship in the sandbox image and in exported projects without a build step).
export type JourneyStatus = "pass" | "fail" | "skip";
export type JourneySeverity = "critical" | "high" | "medium" | "low";
export type Check = { id: string; title: string; severity: JourneySeverity; status: JourneyStatus; route?: string; evidence?: string; group?: string };

export type SchemaField = {
  name: string;
  type: string;
  list: boolean;
  optional: boolean;
  id: boolean;
  unique: boolean;
  defaulted: boolean;
  autoincrement: boolean;
  updatedAt: boolean;
  dbName: string;
  relationFields: string[] | null;
  relationRefs: string[] | null;
  attrs: string;
  isRelation: boolean;
};
export type SchemaModel = { name: string; dbName: string; fields: SchemaField[]; idFields: string[]; uniques: string[][] };
export type Schema = { models: Record<string, SchemaModel>; enums: Record<string, string[]> };

/** A request body shape read from the contract: { key: { hint } | nested shape | [shape] }. */
export type Shape = { [key: string]: { hint: string } | Shape | Shape[] };

export function parsePrismaSchema(text: string): Schema;
export function findModel(schema: Schema, names: string[]): SchemaModel | null;
export function parseShape(text: string): Shape | null;
/** Table cells joined again where a "|" was inside a cell's JSON. */
export function joinSplitCells(parts: string[]): string[];
export function contractShape(spec: string, method: string, path: string): Shape | null;
export function fillShape(shape: Shape | null, ctx: Record<string, unknown>): Record<string, unknown>;
export function findDeep(v: unknown, pred: (o: Record<string, unknown>) => boolean, depth?: number): Record<string, unknown> | null;
export function runJourneys(opts: {
  base: string;
  files: { path: string; content: string }[];
  admin?: { email: string; password: string } | null;
  sql?: ((query: string) => Promise<Record<string, unknown>[]>) | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ journeys: Check[]; attacks: Check[] }>;
export function journeyVerdict(list: Pick<Check, "id" | "status" | "severity">[]): { failing: Check[]; warnings: Check[]; passed: number; skipped: number };
export function valueFor(key: string, hint: string | undefined, ctx: Record<string, unknown>): unknown;
/** The value sent when the tester knows nothing better for a field. */
export const PLACEHOLDER: string;
/** Allowed values written in a contract hint ("PICKUP DELIVERY"), or null. */
export function hintChoices(hint: string | undefined): string[] | null;
/** Field name (lower case) -> the values its Prisma enum allows. */
export function enumChoices(schema: unknown): Record<string, string[]>;
/** Key paths where the tester's PLACEHOLDER was sent. */
export function placeholderPaths(v: unknown, path?: string[]): string[][];
/** The body again with an allowed value where a site refused the tester's PLACEHOLDER with Zod's enum message, or null. */
export function enumRetryBody(responseText: string, body: unknown): Record<string, unknown> | null;
export function fieldOf(model: SchemaModel | null, names: string[]): SchemaField | null;
export function ident(s: string): string;
export function lit(v: unknown): string;
export function rowInserter(schema: Schema, sql: ((query: string) => Promise<Record<string, unknown>[]>) | null): (model: SchemaModel, overrides?: Record<string, unknown>) => Promise<{ id: string; row: Record<string, unknown> }>;
