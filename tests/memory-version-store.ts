// In-memory VersionStore with the same guarantees as the Prisma store (unique numbers, status-guarded updates, ownership), for tests.
import type { Snapshot, VersionRow, VersionStatus, VersionStore } from "@/lib/versions";

export class MemoryVersionStore implements VersionStore {
  histories = new Map<string, Snapshot & { userId: string; status: string }>();
  rows: VersionRow[] = [];
  private n = 0;
  /** Makes the next insert fail once, as if another request had taken the number. */
  failNextInsert = false;

  addHistory(id: string, userId: string, s: Partial<Snapshot> = {}, status = "DONE") {
    this.histories.set(id, { userId, status, spec: "SPEC v1", frontend: "=== FILE: app/page.tsx ===\nexport default function P() { return <p>one</p>; }\n", backend: "=== FILE: app/api/x/route.ts ===\nexport async function GET() {}\n", database: "model A { id String @id }", qa: "QA", flow: null, ...s });
  }
  async history(historyId: string, userId: string) {
    const h = this.histories.get(historyId);
    if (!h || h.userId !== userId) return null;
    const { userId: _u, ...rest } = h;
    void _u;
    return { ...rest };
  }
  async applyToHistory(historyId: string, userId: string, parts: Partial<Snapshot>) {
    const h = this.histories.get(historyId);
    if (!h || h.userId !== userId) return false;
    for (const [k, v] of Object.entries(parts)) if (typeof v === "string") (h as Record<string, unknown>)[k] = v;
    return true;
  }
  async list(historyId: string, userId: string) {
    return this.rows.filter((r) => r.historyId === historyId && r.userId === userId).sort((a, b) => b.number - a.number).map((r) => ({ ...r }));
  }
  async get(historyId: string, userId: string, number: number) {
    const r = this.rows.find((x) => x.historyId === historyId && x.userId === userId && x.number === number);
    return r ? { ...r } : null;
  }
  async getById(id: string) {
    const r = this.rows.find((x) => x.id === id);
    return r ? { ...r } : null;
  }
  async insert(row: Omit<VersionRow, "id" | "createdAt">) {
    if (this.failNextInsert) {
      this.failNextInsert = false;
      // another request took this number first
      this.rows.push({ ...row, id: `v${++this.n}`, createdAt: new Date(), label: "(someone else)" });
      throw new Error("Unique constraint failed on (historyId, number)");
    }
    if (this.rows.some((r) => r.historyId === row.historyId && r.number === row.number)) throw new Error("Unique constraint failed on (historyId, number)");
    const v: VersionRow = { ...row, id: `v${++this.n}`, createdAt: new Date(Date.now() + this.n) };
    this.rows.push(v);
    return { ...v };
  }
  async updateIf(id: string, from: VersionStatus, data: Partial<VersionRow>) {
    const r = this.rows.find((x) => x.id === id);
    if (!r || r.status !== from) return false;
    Object.assign(r, data);
    return true;
  }
  async prune(historyId: string, keep: number, protect: number[]) {
    const all = this.rows.filter((r) => r.historyId === historyId).sort((a, b) => a.number - b.number);
    const extra = all.length - keep;
    if (extra <= 0) return 0;
    const victims = all.filter((r) => r.number !== 1 && r.status !== "CHECKING" && !protect.includes(r.number)).slice(0, extra);
    this.rows = this.rows.filter((r) => !victims.includes(r));
    return victims.length;
  }
}
