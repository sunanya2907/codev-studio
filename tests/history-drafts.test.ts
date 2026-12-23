// A build that did not pass its checks keeps its code as a DRAFT (lib/build/worker-deps.ts saveDraft), and the failure message
// says so ("the unfinished code is kept as a draft in your history"). History used to show only that message again and never
// open it, so the QA report saying what still fails could not be read. Now a draft opens, with a banner; export, changes and
// GitHub are off for drafts (deploy was already refused on the server for builds that are not DONE).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, afterEach } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import HistoryList from "@/app/orchestrate/editor/HistoryList";
import { isDraftItem, type HistoryItem } from "@/app/orchestrate/editor/agents";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const text = (n: ReactNode): string => (n === null || n === undefined || typeof n === "boolean" ? "" : typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(text).join("") : isValidElement(n) ? text((n as El).props.children) : "");
const all = (n: ReactNode, pred: (el: El) => boolean, out: El[] = []): El[] => {
  if (Array.isArray(n)) n.forEach((c) => all(c, pred, out));
  else if (isValidElement(n)) {
    if (pred(n as El)) out.push(n as El);
    all((n as El).props.children, pred, out);
  }
  return out;
};
const item = (over: Partial<HistoryItem>): HistoryItem => ({ id: "h1", prompt: "A bakery", spec: "", frontend: "", backend: "", database: "", createdAt: "2026-12-23T10:00:00Z", status: "DONE", ...over });
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
afterEach(() => vi.unstubAllGlobals());

describe("History: an unfinished build opens as a draft", () => {
  it("a failed build with code opens (no alert) and is marked as a draft; one without code still only explains", () => {
    const onOpen = vi.fn();
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    const draft = item({ id: "d", prompt: "Sunrise Bakery", status: "FAILED", error: "did not pass", frontend: "=== FILE: app/page.tsx ===\nx" });
    const empty = item({ id: "e", prompt: "Empty fail", status: "FAILED", error: "No money" });
    const tree = HistoryList({ items: [draft, empty], currentId: null, onOpen }) as ReactNode;
    const rows = all(tree, (el) => typeof el.props.onClick === "function");
    (rows[0].props.onClick as () => void)();
    expect(onOpen).toHaveBeenCalledWith(draft);
    expect(alert).not.toHaveBeenCalled();
    (rows[1].props.onClick as () => void)();
    expect(alert).toHaveBeenCalledWith("No money");
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(text(tree)).toContain("Draft · not finished");
    expect(text(tree)).toContain("Failed · token returned");
    expect(isDraftItem({ status: "DONE", frontend: "x" })).toBe(false);
    expect(isDraftItem({ status: "FAILED", frontend: "  " })).toBe(false);
  });

  it("the editor: a banner with 'See what still fails' and 'Build again'; export, changes and GitHub off for drafts", () => {
    const src = read("app/orchestrate/EditorClient.tsx");
    expect(src).toContain('setDraftNote(isDraftItem(item) ? item.error || "" : null);');
    expect(src).toMatch(/\{draftNote !== null && \(\s*\/\/[^\n]*\n\s*<div role="status" data-testid="draft-banner"/);
    expect(src).toContain("See what still fails");
    expect(src).toContain('setActiveAgentIndex(Math.max(0, AGENTS.findIndex((a) => a.key === "qa")));');
    expect(src).toContain("Build again");
    expect(src).toContain('setPrompt(prompt.replace(/^\\[app\\]\\s*/, ""));');
    expect(src).toContain("if (draftNote !== null) return; // an unfinished draft is not exported");
    expect(src).toContain("if (draftNote !== null) return; // an unfinished draft is not pushed anywhere");
    expect(src).toContain("disabled={isGenerating || draftNote !== null}");
    // New Chat leaves the draft
    expect(src).toMatch(/setCurrentHistoryId\(null\);\s*setDraftNote\(null\);/);
    // deploying an unfinished build was already refused on the server
    expect(read("app/api/deploy/route.ts")).toContain('if (row.status !== "DONE") return json({ error: "This build is not finished yet." }, 409);');
  });
});
