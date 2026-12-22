// The project's diagrams, drawn from its code (lib/docs/inventory.ts), as Mermaid: GitHub draws them in docs/DIAGRAMS.md and the
// studio's Documents page draws them in the browser. Because they come from the code, they always match it.
import type { JourneySummary } from "@/lib/build/journeys";
import type { Access, Inventory } from "@/lib/docs/inventory";
import { routeMatches } from "@/lib/docs/md";

/** A Mermaid label: quoted, without characters that end it. */
const label = (s: string) => `"${s.replace(/"/g, "#quot;").replace(/[\r\n]+/g, " ").replace(/[<>]/g, "").slice(0, 60)}"`;
const ACCESS_CLASS: Record<Access, string> = { public: "pub", "signed-in": "user", admin: "admin" };
const STYLES = ["classDef pub fill:#0f3a2e,stroke:#34d399,color:#d1fae5", "classDef user fill:#1e293b,stroke:#60a5fa,color:#dbeafe", "classDef admin fill:#3b1d4a,stroke:#c084fc,color:#f3e8ff"];
const MAX = 40;

export function siteMap(inv: Inventory): string {
  const pages = inv.pages.slice(0, MAX);
  if (!pages.length) return "";
  const id = new Map(pages.map((p, i) => [p.route, `p${i}`]));
  const lines = ["flowchart LR"];
  for (const p of pages) lines.push(`  ${id.get(p.route)}[${label(p.route + (p.title ? ` · ${p.title}` : ""))}]:::${ACCESS_CLASS[p.access]}`);
  const edges = new Set<string>();
  for (const p of pages) {
    for (const to of p.links) {
      const target = pages.find((q) => routeMatches(q.route, to));
      if (target && target.route !== p.route) edges.add(`  ${id.get(p.route)} --> ${id.get(target.route)}`);
    }
  }
  // pages nobody links to still hang off the home page, so the map shows the whole site
  const home = id.get("/");
  if (home) for (const p of pages) if (p.route !== "/" && ![...edges].some((e) => e.endsWith(` ${id.get(p.route)}`))) edges.add(`  ${home} -.-> ${id.get(p.route)}`);
  return [...lines, ...[...edges].slice(0, 120), ...STYLES.map((s) => "  " + s)].join("\n");
}

export function dataModel(inv: Inventory): string {
  const models = inv.models.slice(0, MAX);
  if (!models.length) return "";
  const lines = ["erDiagram"];
  const names = new Set(models.map((m) => m.name));
  const rel = new Set<string>();
  for (const m of models) {
    lines.push(`  ${m.name} {`);
    for (const f of m.fields.filter((x) => !names.has(x.type)).slice(0, 25)) {
      const key = f.id ? " PK" : f.foreignKey ? " FK" : f.unique ? " UK" : "";
      lines.push(`    ${f.type.replace(/\W/g, "")}${f.list ? "_list" : ""} ${f.name}${key}${f.optional ? ' "optional"' : ""}`);
    }
    lines.push("  }");
    for (const f of m.fields) {
      if (!f.relation || !names.has(f.relation) || f.list) continue;
      const back = models.find((x) => x.name === f.relation)?.fields.find((x) => x.type === m.name);
      const many = back?.list ?? true;
      const key = [f.relation, m.name].join(">");
      if (!rel.has(key)) rel.add(key), lines.push(`  ${f.relation} ${many ? "||--o{" : "||--o|"} ${m.name} : ${label(f.name)}`);
    }
  }
  return lines.join("\n");
}

export function apiMap(inv: Inventory): string {
  const apis = inv.apis.slice(0, 80);
  if (!apis.length) return "";
  const groups = new Map<string, typeof apis>();
  for (const a of apis) {
    const g = a.route.split("/")[2] || "api";
    groups.set(g, [...(groups.get(g) ?? []), a]);
  }
  const lines = ["flowchart LR", '  site(["Website"])'];
  let n = 0;
  for (const [g, list] of groups) {
    lines.push(`  subgraph g_${g.replace(/\W/g, "_")}[${label("/api/" + g)}]`);
    for (const a of list) lines.push(`    a${n++}[${label(`${a.method} ${a.route}${a.rateLimited ? " · limited" : ""}`)}]:::${ACCESS_CLASS[a.access]}`);
    lines.push("  end");
    lines.push(`  site --> g_${g.replace(/\W/g, "_")}`);
  }
  return [...lines, ...STYLES.map((s) => "  " + s)].join("\n");
}

/** The user journeys the tester ran, in order, coloured by result. */
export function journeysChart(j: JourneySummary | null | undefined): string {
  const checks = (j?.checks ?? []).slice(0, 30);
  if (!checks.length) return "";
  const lines = ["flowchart TD", '  start(["Start: a new visitor"])'];
  checks.forEach((c, i) => {
    lines.push(`  j${i}[${label(c.title)}]:::${c.status === "pass" ? "ok" : c.status === "fail" ? "bad" : "skip"}`);
    lines.push(`  ${i === 0 ? "start" : `j${i - 1}`} --> j${i}`);
  });
  lines.push("  classDef ok fill:#0f3a2e,stroke:#34d399,color:#d1fae5", "  classDef bad fill:#4a1d1d,stroke:#f87171,color:#fee2e2", "  classDef skip fill:#1e293b,stroke:#64748b,color:#cbd5e1");
  return lines.join("\n");
}

const block = (title: string, intro: string, code: string) => (code ? [`## ${title}`, "", intro, "", "```mermaid", code, "```", ""] : [`## ${title}`, "", "_Nothing to draw._", ""]);

export function diagramsMarkdown(appName: string, inv: Inventory, journeys: JourneySummary | null | undefined): string {
  return [
    `# Diagrams: ${appName}`,
    "",
    "Drawn by Build_Core from the project's code, so they always match it. Green = anyone, blue = signed-in users, purple = administrators.",
    "",
    ...block("Site map", "Every page and the links between them (dotted: pages reached from the menu or by typing the address).", siteMap(inv)),
    ...block("Data model", "The database tables (Prisma models), their fields and how they relate.", dataModel(inv)),
    ...block("API map", "Every server endpoint, grouped by resource; \"limited\" = it has a rate limit.", apiMap(inv)),
    ...block("Tested user journeys", "What the journey tester did, in order: green passed, red failed, grey could not be judged.", journeysChart(journeys)),
  ].join("\n");
}
