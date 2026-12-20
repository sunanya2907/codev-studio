// Version history of a build: every saved state (the original build, each customization, each restore) is kept, so a person
// can see what changed (diff), go back one step (undo) or bring back any earlier version (restore).
//
// The CURRENT version is the newest SAVED one; it always equals what GenerationHistory holds. A customization of code (UI, API,
// database) is first a CHECKING version: the worker compiles and tests it (lib/build/version-job.ts) and only then applies it
// (SAVED) or rejects it (FAILED, the saved build stays as it was). This file holds the rules; the database is behind a small
// store interface so the rules are tested without a database (tests/versions.test.ts).
import { diffFileSets, type FileDiff } from "@/lib/diff";
import { parseFiles } from "@/lib/files";

export type VersionKind = "BUILD" | "CUSTOMIZE" | "RESTORE";
export type VersionStatus = "SAVED" | "CHECKING" | "FAILED";
/** The parts of a build that a version holds. */
export type Snapshot = { spec: string; frontend: string; backend: string; database: string; qa: string | null; flow: string | null };
export const SNAPSHOT_KEYS = ["spec", "frontend", "backend", "database", "qa", "flow"] as const;

export type VersionRow = Snapshot & {
  id: string;
  historyId: string;
  userId: string;
  number: number;
  parent: number | null;
  kind: VersionKind;
  agent: string | null;
  label: string;
  status: VersionStatus;
  verification: string | null;
  error: string | null;
  createdAt: Date;
};
/** What the list shows: no code. */
export type VersionMeta = Omit<VersionRow, keyof Snapshot | "userId" | "historyId" | "verification"> & { verified: boolean | null };

export interface VersionStore {
  /** The saved build, if it belongs to this user. */
  history(historyId: string, userId: string): Promise<(Snapshot & { status: string }) | null>;
  /** Writes these parts into the saved build (ownership checked). */
  applyToHistory(historyId: string, userId: string, parts: Partial<Snapshot>): Promise<boolean>;
  list(historyId: string, userId: string): Promise<VersionRow[]>; // newest first
  get(historyId: string, userId: string, number: number): Promise<VersionRow | null>;
  getById(id: string): Promise<VersionRow | null>;
  /** Inserts with the next free number; must fail (throw) if that number was taken meanwhile. */
  insert(row: Omit<VersionRow, "id" | "createdAt">): Promise<VersionRow>;
  /** Changes a version only while it has status `from`. Returns false if it no longer had it (someone else got there first). */
  updateIf(id: string, from: VersionStatus, data: Partial<Omit<VersionRow, "id" | "historyId" | "userId" | "number">>): Promise<boolean>;
  /** Deletes versions of a build so that at most `keep` remain, oldest first, never number 1 and never `protect`. */
  prune(historyId: string, keep: number, protect: number[]): Promise<number>;
}

/** Versions kept per build. The original (number 1) is always kept. */
export const MAX_VERSIONS = Number(process.env.MAX_VERSIONS_PER_BUILD) || 50;
/** Customizations of these parts change the code that runs, so they are checked before they are saved. */
export const CHECKED_AGENTS = new Set(["frontend", "backend", "database"]);

/**
 * Are customizations of code checked before they are saved? CHECK_CUSTOMIZATIONS=1 / 0 decides; without it: always in
 * production (a worker must be running, like for builds), and in development only when VERIFY_SANDBOX turns checking on.
 */
export function customizationChecksOn(env: Record<string, string | undefined> = process.env): boolean {
  const flag = env.CHECK_CUSTOMIZATIONS?.trim();
  if (flag === "1" || flag === "true") return true;
  if (flag === "0" || flag === "false") return false;
  if (env.NODE_ENV === "production") return true;
  const sandbox = (env.VERIFY_SANDBOX ?? "").trim().toLowerCase();
  return !!sandbox && sandbox !== "off";
}

export class VersionError extends Error {
  constructor(
    message: string,
    public code: "NOT_FOUND" | "CHECKING" | "NOT_SAVED" | "NOTHING_TO_UNDO" | "NOT_READY",
    public status = 400,
  ) {
    super(message);
  }
}

const pick = (s: Snapshot): Snapshot => ({ spec: s.spec, frontend: s.frontend, backend: s.backend, database: s.database, qa: s.qa ?? null, flow: s.flow ?? null });
export const sameCode = (a: Snapshot, b: Snapshot) => SNAPSHOT_KEYS.every((k) => (a[k] ?? "") === (b[k] ?? ""));

export function toMeta(v: VersionRow): VersionMeta {
  let verified: boolean | null = null;
  if (v.verification) {
    try {
      const st = (JSON.parse(v.verification) as { status?: string }).status;
      verified = st === "passed" ? true : st === "failed" ? false : null;
    } catch {
      verified = null;
    }
  }
  return { id: v.id, number: v.number, parent: v.parent, kind: v.kind, agent: v.agent, label: v.label, status: v.status, error: v.error, createdAt: v.createdAt, verified };
}

export const current = (list: VersionRow[]) => list.filter((v) => v.status === "SAVED").sort((a, b) => b.number - a.number)[0] ?? null;
export const checking = (list: VersionRow[]) => list.find((v) => v.status === "CHECKING") ?? null;

async function insertNext(store: VersionStore, list: VersionRow[], row: Omit<VersionRow, "id" | "createdAt" | "number">): Promise<VersionRow> {
  let next = list.reduce((m, v) => Math.max(m, v.number), 0) + 1;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await store.insert({ ...row, number: next });
    } catch (e) {
      // someone else took that number: read again and take the next one
      if (attempt === 3) throw e;
      const again = await store.list(row.historyId, row.userId);
      next = again.reduce((m, v) => Math.max(m, v.number), 0) + 1;
    }
  }
  throw new Error("unreachable");
}

/**
 * The version list of a build, creating version 1 ("Original build") from the saved build the first time. Builds made before
 * version history existed get their version 1 this way too. A build that is not finished has no versions yet.
 */
export async function versionsOf(store: VersionStore, historyId: string, userId: string): Promise<VersionRow[]> {
  const list = await store.list(historyId, userId);
  if (list.length) return list;
  const h = await store.history(historyId, userId);
  if (!h) throw new VersionError("Build not found.", "NOT_FOUND", 404);
  if (h.status !== "DONE") return [];
  const v1 = await insertNext(store, [], { historyId, userId, parent: null, kind: "BUILD", agent: null, label: "Original build", status: "SAVED", verification: null, error: null, ...pick(h) });
  return [v1];
}

/** The saved build changed behind version history's back (an older build, a page completed later): record it as a version. */
async function syncWithHistory(store: VersionStore, historyId: string, userId: string, list: VersionRow[]): Promise<VersionRow[]> {
  const h = await store.history(historyId, userId);
  const cur = current(list);
  if (!h || !cur || sameCode(cur, h)) return list;
  const v = await insertNext(store, list, { historyId, userId, parent: cur.number, kind: "BUILD", agent: null, label: "Updated by the studio (pages, QA report or flowcharts)", status: "SAVED", verification: null, error: null, ...pick(h) });
  return [v, ...list];
}

/**
 * A customization: saves it right away (SAVED: spec, QA, flowcharts, or when checking is off) or records it as CHECKING for the
 * worker. Returns the version; with `check` true the caller enqueues the check job.
 */
export async function recordCustomization(
  store: VersionStore,
  input: { historyId: string; userId: string; agent: string; instruction: string; code: string; check: boolean },
): Promise<{ version: VersionRow; applied: boolean }> {
  let list = await versionsOf(store, input.historyId, input.userId);
  if (!list.length) throw new VersionError("This build has not finished yet, so it cannot be changed.", "NOT_READY", 409);
  if (checking(list)) throw new VersionError("Your previous change is still being checked. Please wait until it is saved.", "CHECKING", 409);
  list = await syncWithHistory(store, input.historyId, input.userId, list);
  const cur = current(list)!;
  const snapshot: Snapshot = { ...pick(cur), [input.agent]: input.code };
  const label = input.instruction.replace(/\s+/g, " ").trim().slice(0, 300) || `Changed the ${input.agent}`;
  const status: VersionStatus = input.check ? "CHECKING" : "SAVED";
  const version = await insertNext(store, list, { historyId: input.historyId, userId: input.userId, parent: cur.number, kind: "CUSTOMIZE", agent: input.agent, label, status, verification: null, error: null, ...snapshot });
  if (status === "CHECKING") {
    // Two changes sent at the same moment can both pass the test above. Only the first (lowest number) is checked; the other withdraws.
    const others = (await store.list(input.historyId, input.userId)).filter((v) => v.status === "CHECKING" && v.number < version.number);
    if (others.length) {
      await store.updateIf(version.id, "CHECKING", { status: "FAILED", error: "Another change to this build was sent at the same moment and is being checked first. This one was not saved." });
      throw new VersionError("Your previous change is still being checked. Please wait until it is saved.", "CHECKING", 409);
    }
  }
  if (status === "SAVED") {
    await store.applyToHistory(input.historyId, input.userId, { [input.agent]: input.code });
    await store.prune(input.historyId, MAX_VERSIONS, [version.number]);
  }
  return { version, applied: status === "SAVED" };
}

/** The worker finished checking a CHECKING version. Passed: the (possibly repaired) code is applied. Failed: nothing changes. */
export async function finishCheck(
  store: VersionStore,
  versionId: string,
  result: { ok: true; parts: Pick<Snapshot, "frontend" | "backend" | "database">; verification: string } | { ok: false; error: string; verification: string | null },
): Promise<"SAVED" | "FAILED" | "GONE"> {
  const v = await store.getById(versionId);
  if (!v || v.status !== "CHECKING") return "GONE";
  if (!result.ok) {
    return (await store.updateIf(v.id, "CHECKING", { status: "FAILED", error: result.error.slice(0, 1000), verification: result.verification })) ? "FAILED" : "GONE";
  }
  const won = await store.updateIf(v.id, "CHECKING", { status: "SAVED", ...result.parts, verification: result.verification, error: null });
  if (!won) return "GONE";
  await store.applyToHistory(v.historyId, v.userId, result.parts);
  await store.prune(v.historyId, MAX_VERSIONS, [v.number]);
  return "SAVED";
}

/** Brings back an earlier SAVED version as a new version (history is never rewritten). Undo goes back to what was current before. */
export async function restore(store: VersionStore, historyId: string, userId: string, number: number, opts: { undo?: boolean } = {}): Promise<VersionRow> {
  let list = await versionsOf(store, historyId, userId);
  if (checking(list)) throw new VersionError("A change is still being checked. Please wait until it finishes.", "CHECKING", 409);
  list = await syncWithHistory(store, historyId, userId, list);
  const target = list.find((v) => v.number === number);
  if (!target) throw new VersionError("That version does not exist.", "NOT_FOUND", 404);
  if (target.status !== "SAVED") throw new VersionError("Only saved versions can be restored: this one did not pass its check.", "NOT_SAVED", 400);
  const cur = current(list)!;
  // an undo continues the undo chain (parent of the version undone); an explicit restore can be undone back to `cur`
  const parent = opts.undo ? (list.find((v) => v.number === cur.parent)?.parent ?? null) : cur.number;
  const label = opts.undo ? `Undo: back to version ${target.number}` : `Restored version ${target.number}`;
  const v = await insertNext(store, list, { historyId, userId, parent, kind: "RESTORE", agent: null, label, status: "SAVED", verification: target.verification, error: null, ...pick(target) });
  await store.applyToHistory(historyId, userId, pick(target));
  await store.prune(historyId, MAX_VERSIONS, [v.number, target.number]);
  return v;
}

/** Goes back one step: to the version that was current before the current one. */
export async function undo(store: VersionStore, historyId: string, userId: string): Promise<VersionRow> {
  const list = await versionsOf(store, historyId, userId);
  const cur = current(list);
  if (!cur || cur.parent === null) throw new VersionError("There is nothing to undo.", "NOTHING_TO_UNDO", 400);
  const target = list.find((v) => v.number === cur.parent && v.status === "SAVED");
  if (!target) throw new VersionError("The version before this one is no longer kept, so it cannot be undone.", "NOTHING_TO_UNDO", 400);
  return restore(store, historyId, userId, target.number, { undo: true });
}

/** Every file of a snapshot, by the path a person knows it by. */
export function filesOf(s: Snapshot): Map<string, string> {
  const m = new Map<string, string>();
  if (s.spec) m.set("SRS.md", s.spec);
  for (const f of parseFiles(s.frontend || "", "app/page.tsx")) m.set(f.path, f.content);
  for (const f of parseFiles(s.backend || "", "app/api/route.ts")) m.set(f.path, f.content);
  if (s.database) m.set("prisma/schema.prisma", s.database);
  if (s.qa) m.set("QA-report.md", s.qa);
  if (s.flow) m.set("FLOWCHARTS.md", s.flow);
  return m;
}

/** What changed from version `from` to version `to`, file by file. */
export function diffSnapshots(from: Snapshot, to: Snapshot, context = 3): FileDiff[] {
  return diffFileSets(filesOf(from), filesOf(to), context);
}
