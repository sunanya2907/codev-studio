// A small in-memory stand-in for the Prisma client of a GENERATED website, for running the integration blocks' real route handlers in
// tests (tests/blocks-run.test.ts). It supports what the blocks use: create, findUnique, findFirst, findMany, update, updateMany,
// deleteMany, count and aggregate, with where (equality, null, in, not, gt/gte/lt/lte), select, orderBy and take, and unique keys
// (a duplicate throws { code: "P2002" } like Prisma).
type Row = Record<string, any>;
type Where = Record<string, any>;

const UNIQUE: Record<string, string[]> = { payment: ["providerRef"], user: ["email", "googleId"] };
const DEFAULTS: Record<string, () => Row> = {
  payment: () => ({ userId: null, providerPaymentId: null, paidAt: null, status: "CREATED" }),
  notification: () => ({ link: null, readAt: null }),
  upload: () => ({ public: false }),
  user: () => ({ role: "USER", blockedAt: null, googleId: null, name: null }),
  order: () => ({ status: "PENDING" }),
};

function matchValue(v: any, cond: any): boolean {
  if (cond === null) return v === null || v === undefined;
  if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
  if (typeof cond === "object" && !Array.isArray(cond)) {
    for (const [op, x] of Object.entries(cond)) {
      if (op === "in" && !(x as any[]).includes(v)) return false;
      if (op === "notIn" && (x as any[]).includes(v)) return false;
      if (op === "not" && matchValue(v, x)) return false;
      if (op === "equals" && !matchValue(v, x)) return false;
      if (op === "gt" && !(v > (x as any))) return false;
      if (op === "gte" && !(v >= (x as any))) return false;
      if (op === "lt" && !(v < (x as any))) return false;
      if (op === "lte" && !(v <= (x as any))) return false;
      if (op === "startsWith" && !(typeof v === "string" && v.startsWith(x as string))) return false;
    }
    return true;
  }
  return v === cond;
}
const matches = (row: Row, where: Where = {}): boolean => Object.entries(where).every(([k, c]) => (k === "AND" ? (c as Where[]).every((w): boolean => matches(row, w)) : k === "OR" ? (c as Where[]).some((w): boolean => matches(row, w)) : matchValue(row[k], c)));
const project = (row: Row, select?: Record<string, boolean>) => (select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k] ?? null])) : { ...row });

export function createFakePrisma() {
  const tables: Record<string, Row[]> = {};
  let seq = 0;
  const calls: { model: string; op: string; args: any }[] = [];
  const table = (m: string) => (tables[m] ??= []);
  const checkUnique = (m: string, row: Row, except?: Row) => {
    for (const k of UNIQUE[m] ?? []) if (row[k] !== null && row[k] !== undefined && table(m).some((r) => r !== except && r[k] === row[k])) throw Object.assign(new Error(`Unique constraint failed on ${m}.${k}`), { code: "P2002" });
  };
  const model = (m: string) => ({
    async create({ data, select }: { data: Row; select?: any }) {
      calls.push({ model: m, op: "create", args: data });
      const now = new Date();
      const row: Row = { id: `${m}_${++seq}`, createdAt: now, updatedAt: now, ...(DEFAULTS[m]?.() ?? {}), ...data };
      checkUnique(m, row);
      table(m).push(row);
      return project(row, select);
    },
    async findUnique({ where, select }: { where: Where; select?: any }) {
      const r = table(m).find((x) => matches(x, where));
      return r ? project(r, select) : null;
    },
    async findFirst({ where, select }: { where?: Where; select?: any } = {}) {
      const r = table(m).find((x) => matches(x, where));
      return r ? project(r, select) : null;
    },
    async findMany({ where, select, orderBy, take }: { where?: Where; select?: any; orderBy?: Record<string, "asc" | "desc">; take?: number } = {}) {
      let rows = table(m).filter((x) => matches(x, where));
      if (orderBy) {
        const [[k, dir]] = Object.entries(orderBy);
        rows = [...rows].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (dir === "desc" ? -1 : 1));
      }
      return rows.slice(0, take ?? rows.length).map((r) => project(r, select));
    },
    async update({ where, data, select }: { where: Where; data: Row; select?: any }) {
      calls.push({ model: m, op: "update", args: { where, data } });
      const r = table(m).find((x) => matches(x, where));
      if (!r) throw Object.assign(new Error("Record to update not found."), { code: "P2025" });
      checkUnique(m, { ...r, ...data }, r);
      Object.assign(r, data, { updatedAt: new Date() });
      return project(r, select);
    },
    async updateMany({ where, data }: { where?: Where; data: Row }) {
      calls.push({ model: m, op: "updateMany", args: { where, data } });
      const rows = table(m).filter((x) => matches(x, where));
      for (const r of rows) Object.assign(r, data, { updatedAt: new Date() });
      return { count: rows.length };
    },
    async deleteMany({ where }: { where?: Where } = {}) {
      const before = table(m).length;
      tables[m] = table(m).filter((x) => !matches(x, where));
      return { count: before - tables[m].length };
    },
    async count({ where }: { where?: Where } = {}) {
      return table(m).filter((x) => matches(x, where)).length;
    },
    async aggregate({ where, _sum }: { where?: Where; _sum?: Record<string, boolean> }) {
      const rows = table(m).filter((x) => matches(x, where));
      return { _sum: Object.fromEntries(Object.keys(_sum ?? {}).map((k) => [k, rows.length ? rows.reduce((s, r) => s + Number(r[k] ?? 0), 0) : null])) };
    },
  });
  const models = new Map<string, ReturnType<typeof model>>();
  const db = new Proxy({} as Record<string, ReturnType<typeof model>>, {
    get: (_t, name: string) => {
      if (typeof name !== "string" || name === "then") return undefined;
      if (!models.has(name)) models.set(name, model(name));
      return models.get(name);
    },
  });
  return { db, tables, calls, table };
}
export type FakePrisma = ReturnType<typeof createFakePrisma>;
