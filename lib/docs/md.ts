// Small Markdown helpers for the documents (lib/docs): tables, safe text, and which checks prove which route.
import type { SecurityProbe } from "@/lib/build/verify-types";

/** Text in a table cell or a sentence: one line, no table breaks, no HTML. */
export const cell = (v: unknown): string =>
  String(v ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .trim() || "-";

export function table(head: string[], rows: unknown[][]): string {
  if (!rows.length) return "_None._";
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

export const RESULT: Record<string, string> = { pass: "✅ passed", ok: "✅ passed", fail: "❌ failed", failed: "❌ failed", skip: "⏭ not judged", skipped: "⏭ skipped" };
export const result = (status: string) => RESULT[status] ?? status;

export const ms = (n: number) => (n >= 60_000 ? `${(n / 60_000).toFixed(1)} min` : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);

/** "/api/orders/[id]" matches "/api/orders/ck12..." and "/api/orders/[id]" itself; "/docs/[...slug]" matches any depth. */
export function routeMatches(pattern: string, actual: string | undefined): boolean {
  if (!actual) return false;
  const path = actual.split("?")[0].replace(/\/+$/, "") || "/";
  if (path === pattern) return true;
  const re = pattern
    .replace(/\[\[?\.\.\.[^\]]+\]?\]/g, "\u0001") // catch-all segments
    .replace(/\[[^\]]+\]/g, "\u0002") // one dynamic segment
    .replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    .replace(/\u0001/g, ".+")
    .replace(/\u0002/g, "[^/]+");
  return new RegExp("^" + re + "$").test(path);
}

export type Proof = { status: "passed" | "failed" | "not tested"; checks: SecurityProbe[] };

/** "GET /api/admin/users" -> { method: "GET", path: "/api/admin/users" }; "/login" -> { method: null, path: "/login" } */
export function splitRoute(route: string | undefined): { method: string | null; path: string | undefined } {
  const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/i.exec(route ?? "");
  return m ? { method: m[1].toUpperCase(), path: m[2] } : { method: null, path: route };
}

/**
 * What the checks say about one page or endpoint: failed when any check of it failed, passed when some passed, else not tested.
 * `method`: only checks of that method count (a check without a method counts for every method of the address).
 */
export function proofFor(route: string, checks: SecurityProbe[], method?: string): Proof {
  const mine = checks.filter((c) => {
    if (c.status === "skip") return false;
    const r = splitRoute(c.route);
    return routeMatches(route, r.path) && (!method || !r.method || r.method === method);
  });
  if (mine.some((c) => c.status === "fail")) return { status: "failed", checks: mine };
  if (mine.length) return { status: "passed", checks: mine };
  return { status: "not tested", checks: [] };
}

export const proofText = (p: Proof) =>
  p.status === "not tested" ? "not tested automatically" : `${p.status === "passed" ? "✅" : "❌"} ${p.checks.slice(0, 3).map((c) => c.id).join(", ")}${p.checks.length > 3 ? ` +${p.checks.length - 3}` : ""}`;

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
