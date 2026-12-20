import "server-only";
// The real VersionStore: BuildVersion rows and the GenerationHistory row they belong to (ownership checked on every call).
import { db } from "@/lib/db";
import type { Snapshot, VersionKind, VersionRow, VersionStatus, VersionStore } from "@/lib/versions";

/* eslint-disable @typescript-eslint/no-explicit-any */
const asRow = (r: any): VersionRow => ({ ...r, kind: r.kind as VersionKind, status: r.status as VersionStatus });

export const versionStore: VersionStore = {
  async history(historyId, userId) {
    const h = await db.generationHistory.findFirst({
      where: { id: historyId, userId },
      select: { spec: true, frontend: true, backend: true, database: true, qa: true, flow: true, status: true },
    });
    return h ? { ...h, qa: h.qa ?? null, flow: h.flow ?? null } : null;
  },
  async applyToHistory(historyId, userId, parts: Partial<Snapshot>) {
    const data: Record<string, string> = {};
    for (const [k, v] of Object.entries(parts)) if (typeof v === "string") data[k] = v;
    if (!Object.keys(data).length) return true;
    const r = await db.generationHistory.updateMany({ where: { id: historyId, userId }, data });
    return r.count === 1;
  },
  async list(historyId, userId) {
    const rows = await db.buildVersion.findMany({ where: { historyId, userId }, orderBy: { number: "desc" } });
    return rows.map(asRow);
  },
  async get(historyId, userId, number) {
    const r = await db.buildVersion.findFirst({ where: { historyId, userId, number } });
    return r ? asRow(r) : null;
  },
  async getById(id) {
    const r = await db.buildVersion.findUnique({ where: { id } });
    return r ? asRow(r) : null;
  },
  async insert(row) {
    return asRow(await db.buildVersion.create({ data: row })); // @@unique([historyId, number]) refuses a taken number
  },
  async updateIf(id, from, data) {
    const r = await db.buildVersion.updateMany({ where: { id, status: from }, data });
    return r.count === 1;
  },
  async prune(historyId, keep, protect) {
    const rows = await db.buildVersion.findMany({ where: { historyId }, orderBy: { number: "asc" }, select: { id: true, number: true, status: true } });
    const extra = rows.length - keep;
    if (extra <= 0) return 0;
    const victims = rows.filter((r) => r.number !== 1 && r.status !== "CHECKING" && !protect.includes(r.number)).slice(0, extra).map((r) => r.id);
    if (!victims.length) return 0;
    const d = await db.buildVersion.deleteMany({ where: { id: { in: victims } } });
    return d.count;
  },
};
