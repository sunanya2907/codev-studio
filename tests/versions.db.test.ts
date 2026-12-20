// Runs the REAL Prisma version store against a REAL database (PostgreSQL or MySQL). Off by default; CI runs it next to the queue test:
//   QUEUE_DB_TEST=1 DATABASE_URL=... npx vitest run tests/versions.db.test.ts      (after `prisma db push`)
// It checks what the in-memory store cannot: the unique (historyId, number) key, the compare-and-set status change, ownership in SQL,
// pruning, and long code (texts larger than 64 KB) surviving the round trip.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { db } from "@/lib/db";
import { versionStore } from "@/lib/versions-db";
import { finishCheck, recordCustomization, restore, undo, versionsOf } from "@/lib/versions";

// Safety: only against a database on this machine (CI service containers included). It creates and deletes its own rows only.
const enabled = process.env.QUEUE_DB_TEST === "1" && /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "");
const tag = `v${Date.now()}`;
const big = (t: string) => `=== FILE: app/page.tsx ===\n${`// ${t} ${"x".repeat(90)}\n`.repeat(1200)}`; // ~110 KB
let userId = "";
let historyId = "";

describe.skipIf(!enabled)("prisma version store (real database)", () => {
  beforeAll(async () => {
    userId = (await db.user.create({ data: { email: `${tag}@test.local` } })).id;
    historyId = (await db.generationHistory.create({ data: { userId, prompt: "p", spec: "SPEC", frontend: big("one"), backend: "B", database: "D", qa: "QA", status: "DONE" } as never })).id;
  });
  afterAll(async () => {
    await db.buildVersion.deleteMany({ where: { userId } });
    await db.generationHistory.deleteMany({ where: { userId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  });

  it("version 1, a checked change that passes, long code intact, someone else locked out", async () => {
    const list = await versionsOf(versionStore, historyId, userId);
    expect(list.map((v) => v.number)).toEqual([1]);
    expect(list[0].frontend).toBe(big("one"));
    await expect(versionsOf(versionStore, historyId, "someone-else")).rejects.toMatchObject({ status: 404 });

    const r = await recordCustomization(versionStore, { historyId, userId, agent: "frontend", instruction: "two", code: big("two"), check: true });
    expect(r.version).toMatchObject({ number: 2, status: "CHECKING" });
    expect((await db.generationHistory.findUnique({ where: { id: historyId } }))!.frontend).toBe(big("one"));
    expect(await finishCheck(versionStore, r.version.id, { ok: true, parts: { frontend: big("two fixed"), backend: "B", database: "D" }, verification: "{}" })).toBe("SAVED");
    expect(await finishCheck(versionStore, r.version.id, { ok: false, error: "late", verification: null })).toBe("GONE"); // only once
    expect((await db.generationHistory.findUnique({ where: { id: historyId } }))!.frontend).toBe(big("two fixed"));
  });

  it("the unique number key: an insert with a taken number is refused by the database", async () => {
    const v1 = (await versionStore.get(historyId, userId, 1))!;
    const { id: _id, createdAt: _c, ...row } = v1;
    await expect(versionStore.insert(row)).rejects.toBeTruthy();
  });

  it("changes sent at the same moment: one is checked, the others refused, numbers never repeat", async () => {
    const send = (t: string) => recordCustomization(versionStore, { historyId, userId, agent: "backend", instruction: t, code: t, check: true });
    const results = await Promise.allSettled([send("a"), send("b"), send("c"), send("d")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rows = await db.buildVersion.findMany({ where: { historyId } });
    expect(rows.filter((v) => v.status === "CHECKING")).toHaveLength(1);
    expect(new Set(rows.map((v) => v.number)).size).toBe(rows.length);
    const checking = rows.find((v) => v.status === "CHECKING")!;
    expect(await finishCheck(versionStore, checking.id, { ok: false, error: "did not build", verification: null })).toBe("FAILED");
    expect((await db.generationHistory.findUnique({ where: { id: historyId } }))!.backend).toBe("B");
  });

  it("restore and undo write the saved build; pruning keeps version 1 and the current one", async () => {
    await restore(versionStore, historyId, userId, 1);
    expect((await db.generationHistory.findUnique({ where: { id: historyId } }))!.frontend).toBe(big("one"));
    await undo(versionStore, historyId, userId);
    expect((await db.generationHistory.findUnique({ where: { id: historyId } }))!.frontend).toBe(big("two fixed"));
    const before = await db.buildVersion.count({ where: { historyId } });
    const cur = (await versionStore.list(historyId, userId)).find((v) => v.status === "SAVED")!;
    const removed = await versionStore.prune(historyId, 2, [cur.number]);
    const left = await db.buildVersion.findMany({ where: { historyId }, select: { number: true } });
    expect(removed).toBe(before - 2);
    expect(left.map((v) => v.number).sort((a, b) => a - b)).toEqual([1, cur.number]);
  });
});
