import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyDiff, diffFileSets, diffLines, toHunks } from "@/lib/diff";
import {
  CHECKED_AGENTS,
  current,
  customizationChecksOn,
  diffSnapshots,
  filesOf,
  finishCheck,
  recordCustomization,
  restore,
  toMeta,
  undo,
  VersionError,
  versionsOf,
} from "@/lib/versions";
import { MemoryVersionStore } from "./memory-version-store";

describe("line diff", () => {
  const cases: [string, string][] = [
    ["", ""],
    ["a\nb\nc", "a\nb\nc"],
    ["", "x\ny"],
    ["x\ny", ""],
    ["a\nb\nc\nd", "a\nB\nc\nd"],
    ["a\nb\nc", "a\nc"],
    ["a\nc", "a\nb\nc"],
    ["one\ntwo\nthree\nfour\nfive", "zero\none\nthree\nfour\nsix\nfive"],
    ["a\nb\na\nb\na", "b\na\nb\na\nb"],
  ];
  it.each(cases)("is exact: applying the diff of %j gives the new text back", (a, b) => {
    const lines = diffLines(a, b);
    expect(applyDiff(lines)).toBe(b.replace(/\n$/, ""));
    expect(lines.filter((l) => l.type !== "add").map((l) => l.text).join("\n")).toBe(a.replace(/\n$/, ""));
  });

  it("is minimal for a one-line change in a large file, with correct line numbers", () => {
    const old = Array.from({ length: 2000 }, (_, i) => `line ${i + 1}`).join("\n");
    const neu = old.replace("line 1500", "line 1500 changed");
    const lines = diffLines(old, neu);
    expect(lines.filter((l) => l.type === "del")).toEqual([{ type: "del", text: "line 1500", oldNo: 1500 }]);
    expect(lines.filter((l) => l.type === "add")).toEqual([{ type: "add", text: "line 1500 changed", newNo: 1500 }]);
    const hunks = toHunks(lines, 2);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ oldStart: 1498, newStart: 1498 });
    expect(hunks[0].lines.map((l) => l.type)).toEqual(["same", "same", "del", "add", "same", "same"]);
  });

  it("line endings and a final newline are not changes", () => {
    expect(diffFileSets(new Map([["a.ts", "x\r\ny\n"]]), new Map([["a.ts", "x\ny"]]))).toEqual([]);
  });

  it("far-apart changes become separate hunks; close ones merge", () => {
    const old = Array.from({ length: 50 }, (_, i) => `l${i}`);
    const far = [...old];
    far[5] = "X";
    far[40] = "Y";
    expect(toHunks(diffLines(old.join("\n"), far.join("\n")), 3)).toHaveLength(2);
    const near = [...old];
    near[5] = "X";
    near[9] = "Y";
    expect(toHunks(diffLines(old.join("\n"), near.join("\n")), 3)).toHaveLength(1);
  });

  it("files added, removed and changed; huge files are summarised, not diffed", () => {
    const big = Array.from({ length: 9000 }, (_, i) => `${i}`).join("\n");
    const d = diffFileSets(new Map([["keep.ts", "same"], ["gone.ts", "x"], ["edit.ts", "a\nb"], ["big.ts", big]]), new Map([["keep.ts", "same"], ["new.ts", "y"], ["edit.ts", "a\nc"], ["big.ts", big + "\nmore"]]));
    expect(d.map((f) => [f.path, f.status, f.added, f.removed])).toEqual([
      ["big.ts", "changed", 9001, 9000],
      ["edit.ts", "changed", 1, 1],
      ["gone.ts", "removed", 0, 1],
      ["new.ts", "added", 1, 0],
    ]);
    expect(d[0].tooLarge).toBe(true);
  });

  it("completely different files still diff correctly (coarse fallback)", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    const lines = diffLines(a, b);
    expect(applyDiff(lines)).toBe(b);
    expect(lines.filter((l) => l.type === "del")).toHaveLength(3000);
  });
});

describe("version history", () => {
  let store: MemoryVersionStore;
  const H = "h1";
  const U = "u1";
  const ui = (text: string) => `=== FILE: app/page.tsx ===\nexport default function P() { return <p>${text}</p>; }\n`;
  beforeEach(() => {
    store = new MemoryVersionStore();
    store.addHistory(H, U);
  });

  it("version 1 is the original build, made the first time history is looked at; not for someone else's build or an unfinished one", async () => {
    const list = await versionsOf(store, H, U);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ number: 1, kind: "BUILD", label: "Original build", status: "SAVED", parent: null, spec: "SPEC v1" });
    expect(await versionsOf(store, H, U)).toHaveLength(1); // not twice
    await expect(versionsOf(store, H, "intruder")).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    store.addHistory("h2", U, {}, "BUILDING");
    expect(await versionsOf(store, "h2", U)).toEqual([]);
  });

  it("a spec change is saved at once; a UI change is CHECKING and the saved build is untouched until it passes", async () => {
    const spec = await recordCustomization(store, { historyId: H, userId: U, agent: "spec", instruction: "add a FAQ page", code: "SPEC v2", check: CHECKED_AGENTS.has("spec") });
    expect(spec).toMatchObject({ applied: true, version: { number: 2, status: "SAVED", parent: 1, kind: "CUSTOMIZE", agent: "spec", label: "add a FAQ page" } });
    expect(store.histories.get(H)!.spec).toBe("SPEC v2");

    const r = await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "bigger title", code: ui("two"), check: CHECKED_AGENTS.has("frontend") });
    expect(r).toMatchObject({ applied: false, version: { number: 3, status: "CHECKING", parent: 2, spec: "SPEC v2", frontend: ui("two") } });
    expect(store.histories.get(H)!.frontend).toBe(ui("one")); // NOT saved yet
    expect(current(await store.list(H, U))!.number).toBe(2);
    // while one change is being checked, no second change and no restore
    await expect(recordCustomization(store, { historyId: H, userId: U, agent: "backend", instruction: "x", code: "y", check: true })).rejects.toMatchObject({ code: "CHECKING", status: 409 });
    await expect(restore(store, H, U, 1)).rejects.toMatchObject({ code: "CHECKING" });
  });

  it("a check that passes saves the REPAIRED code; a check that fails leaves the saved build exactly as it was", async () => {
    const r = await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "x", code: ui("two"), check: true });
    const repaired = { frontend: ui("two, repaired"), backend: store.histories.get(H)!.backend, database: store.histories.get(H)!.database };
    expect(await finishCheck(store, r.version.id, { ok: true, parts: repaired, verification: JSON.stringify({ status: "passed" }) })).toBe("SAVED");
    expect(store.histories.get(H)!.frontend).toBe(ui("two, repaired"));
    const v = (await store.getById(r.version.id))!;
    expect(v).toMatchObject({ status: "SAVED", frontend: ui("two, repaired") });
    expect(toMeta(v).verified).toBe(true);
    expect(await finishCheck(store, r.version.id, { ok: false, error: "late", verification: null })).toBe("GONE"); // only once

    const bad = await recordCustomization(store, { historyId: H, userId: U, agent: "backend", instruction: "break it", code: "broken", check: true });
    expect(await finishCheck(store, bad.version.id, { ok: false, error: "Type error in app/api/x/route.ts", verification: JSON.stringify({ status: "failed" }) })).toBe("FAILED");
    expect(store.histories.get(H)!.backend).not.toBe("broken");
    expect((await store.getById(bad.version.id))!).toMatchObject({ status: "FAILED", error: "Type error in app/api/x/route.ts" });
    expect(current(await store.list(H, U))!.number).toBe(r.version.number);
  });

  it("undo walks back one step at a time, then says there is nothing to undo", async () => {
    await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "two", code: ui("two"), check: false });
    await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "three", code: ui("three"), check: false });
    expect(store.histories.get(H)!.frontend).toBe(ui("three"));
    const u1 = await undo(store, H, U);
    expect(u1).toMatchObject({ number: 4, kind: "RESTORE", label: "Undo: back to version 2", frontend: ui("two") });
    expect(store.histories.get(H)!.frontend).toBe(ui("two"));
    const u2 = await undo(store, H, U);
    expect(u2).toMatchObject({ number: 5, frontend: ui("one") });
    expect(store.histories.get(H)!.frontend).toBe(ui("one"));
    await expect(undo(store, H, U)).rejects.toMatchObject({ code: "NOTHING_TO_UNDO" });
  });

  it("restore brings back any saved version as a NEW version (nothing is lost), and that restore can itself be undone", async () => {
    await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "two", code: ui("two"), check: false });
    await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "three", code: ui("three"), check: false });
    const r = await restore(store, H, U, 1);
    expect(r).toMatchObject({ number: 4, kind: "RESTORE", parent: 3, label: "Restored version 1", frontend: ui("one") });
    expect((await store.list(H, U)).map((v) => v.number)).toEqual([4, 3, 2, 1]);
    const back = await undo(store, H, U);
    expect(back.frontend).toBe(ui("three"));
    expect(store.histories.get(H)!.frontend).toBe(ui("three"));
  });

  it("a FAILED version can never be restored; a missing one is a 404", async () => {
    const bad = await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "x", code: ui("bad"), check: true });
    await finishCheck(store, bad.version.id, { ok: false, error: "no", verification: null });
    await expect(restore(store, H, U, bad.version.number)).rejects.toMatchObject({ code: "NOT_SAVED" });
    await expect(restore(store, H, U, 99)).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(new VersionError("x", "NOT_FOUND", 404)).toBeInstanceOf(Error);
  });

  it("a change made to the saved build outside version history (pages completed, QA report) is recorded before the next change", async () => {
    await versionsOf(store, H, U);
    store.histories.get(H)!.qa = "QA report filled in later";
    const r = await recordCustomization(store, { historyId: H, userId: U, agent: "spec", instruction: "x", code: "SPEC v2", check: false });
    const list = await store.list(H, U);
    expect(list.map((v) => [v.number, v.kind, v.qa])).toEqual([
      [3, "CUSTOMIZE", "QA report filled in later"],
      [2, "BUILD", "QA report filled in later"],
      [1, "BUILD", "QA"],
    ]);
    expect(r.version.parent).toBe(2);
  });

  it("two requests racing for the same number: the second takes the next number instead of failing", async () => {
    await versionsOf(store, H, U);
    store.failNextInsert = true;
    const r = await recordCustomization(store, { historyId: H, userId: U, agent: "spec", instruction: "x", code: "SPEC v2", check: false });
    expect(r.version.number).toBe(3);
  });

  it("two code changes sent at the same moment: exactly one is checked, the other is refused and never saved", async () => {
    await versionsOf(store, H, U);
    const send = (t: string) => recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: t, code: ui(t), check: true });
    const results = await Promise.allSettled([send("a"), send("b"), send("c")]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "CHECKING", status: 409 });
    const list = await store.list(H, U);
    expect(list.filter((v) => v.status === "CHECKING")).toHaveLength(1);
    expect(store.histories.get(H)!.frontend).toBe(ui("one"));
  });

  it("keeps at most MAX_VERSIONS per build, never deleting version 1, the current one or a version being checked", async () => {
    vi.stubEnv("MAX_VERSIONS_PER_BUILD", "5");
    vi.resetModules();
    const fresh = await import("@/lib/versions");
    expect(fresh.MAX_VERSIONS).toBe(5);
    for (let i = 2; i <= 9; i++) await fresh.recordCustomization(store, { historyId: H, userId: U, agent: "spec", instruction: `v${i}`, code: `SPEC v${i}`, check: false });
    const nums = (await store.list(H, U)).map((v) => v.number);
    expect(nums).toEqual([9, 8, 7, 6, 1]);
    expect(store.histories.get(H)!.spec).toBe("SPEC v9");
    vi.unstubAllEnvs();
  });

  it("diff between versions is per file, with the paths a person knows", async () => {
    const v1 = (await versionsOf(store, H, U))[0];
    const r = await recordCustomization(store, { historyId: H, userId: U, agent: "frontend", instruction: "two", code: ui("two") + "=== FILE: app/about/page.tsx ===\nexport default function A() { return null; }\n", check: false });
    const d = diffSnapshots(v1, r.version);
    expect(d.map((f) => [f.path, f.status])).toEqual([["app/about/page.tsx", "added"], ["app/page.tsx", "changed"]]);
    expect([...filesOf(v1).keys()]).toEqual(["SRS.md", "app/page.tsx", "app/api/x/route.ts", "prisma/schema.prisma", "QA-report.md"]);
  });

  it("customizations are checked always in production, and in development only when a sandbox is set (or when forced)", () => {
    expect(customizationChecksOn({ NODE_ENV: "production" })).toBe(true);
    expect(customizationChecksOn({ NODE_ENV: "production", CHECK_CUSTOMIZATIONS: "0" })).toBe(false);
    expect(customizationChecksOn({ NODE_ENV: "development" })).toBe(false);
    expect(customizationChecksOn({ NODE_ENV: "development", VERIFY_SANDBOX: "local" })).toBe(true);
    expect(customizationChecksOn({ NODE_ENV: "development", VERIFY_SANDBOX: "off" })).toBe(false);
    expect(customizationChecksOn({ CHECK_CUSTOMIZATIONS: "1" })).toBe(true);
    expect([...CHECKED_AGENTS].sort()).toEqual(["backend", "database", "frontend"]);
  });
});
