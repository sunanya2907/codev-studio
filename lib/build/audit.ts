// Accessibility, SEO and performance checks of a generated website (Phase 3).
//
// Accessibility (WCAG 2.1 A/AA basics) is read from the code's structure with the TypeScript parser, not with text patterns. The rules
// that are certain and that the Fixer can always repair BLOCK delivery like a failed build does (the verify loop hands them to the
// Fixer): images without alt text, form fields without a label, buttons and links without a name, a positive tab order, a page
// without a language. Less certain ones (a clickable <div>, a page without a main heading) are reported, never blocking.
// SEO: what is missing (site metadata, page titles, sitemap, robots) is reported; lib/seo.ts writes most of it by code.
// Performance: the size of each page's JavaScript is read from the `next build` output the sandbox already returns, and pages over the
// budget are reported (not blocking: the Fixer cannot reliably make a page smaller).
import ts from "typescript";
import { parseFiles, type GenFile } from "@/lib/files";
import type { BuildError, RunnerReport } from "@/lib/build/verify-types";
import { fixerProtectedPaths } from "@/lib/project";

export type A11yRule = "img-alt" | "control-label" | "button-name" | "link-name" | "tabindex-positive" | "html-lang" | "clickable-element" | "page-heading";
export type AuditFinding = { file: string; line: number; rule: A11yRule | "seo-metadata" | "seo-description"; message: string; blocking: boolean };

const BLOCKING: ReadonlySet<string> = new Set(["img-alt", "control-label", "button-name", "link-name", "tabindex-positive", "html-lang"]);
const CONTROL_TAGS = new Set(["input", "select", "textarea", "Input", "Select", "Textarea"]);
const NOT_LABELLED_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);
const MESSAGES: Record<A11yRule, string> = {
  "img-alt": 'Image without alt text. Add alt="what it shows" (or alt="" for a purely decorative image).',
  "control-label": 'Form field without a label. Wrap it in <Field label="..."> (components/ui/Field), or give it a <label htmlFor> with a matching id, or aria-label. A placeholder is not a label.',
  "button-name": 'Button without a name (only an icon). Add aria-label="what it does" or visible text.',
  "link-name": 'Link without a name (only an icon or image without alt). Add aria-label="where it goes" or visible text.',
  "tabindex-positive": "Positive tabIndex changes the keyboard order. Use tabIndex={0} or {-1} only.",
  "html-lang": '<html> without lang. Use <html lang="en"> (or the site\'s language, e.g. "hi").',
  "clickable-element": 'A clickable <div>/<span> cannot be used with the keyboard. Use a <button type="button"> (or add role="button", tabIndex={0} and onKeyDown).',
  "page-heading": "The page has no main heading (<h1> or PageHeader). Screen-reader users and search engines need one per page.",
};

type Attrs = Map<string, ts.JsxAttribute>;
const tagName = (n: ts.JsxTagNameExpression) => n.getText();
function attrsOf(node: ts.JsxOpeningLikeElement): { attrs: Attrs; spread: boolean } {
  const attrs: Attrs = new Map();
  let spread = false;
  for (const p of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(p)) spread = true;
    else attrs.set(p.name.getText(), p);
  }
  return { attrs, spread };
}
const literal = (a: ts.JsxAttribute | undefined): string | null => {
  const init = a?.initializer;
  if (!init) return a ? "true" : null;
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression) {
    const e = init.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (ts.isNumericLiteral(e)) return e.text;
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return "-" + e.operand.text;
  }
  return null; // a dynamic value: trusted
};
const childrenOf = (n: ts.Node): readonly ts.JsxChild[] => (ts.isJsxElement(n) ? n.children : ts.isJsxFragment(n) ? n.children : []);

/** Does this element have a name a screen reader can read: text, an expression, or an image with alt text inside it? */
function hasName(n: ts.Node): boolean {
  for (const c of childrenOf(n)) {
    if (ts.isJsxText(c) && c.text.trim()) return true;
    if (ts.isJsxExpression(c) && c.expression) return true; // {label}, {t("...")}: a value, trusted
    if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) {
      const open = ts.isJsxElement(c) ? c.openingElement : c;
      const { attrs, spread } = attrsOf(open);
      if (spread || attrs.has("aria-label") || attrs.has("aria-labelledby")) return true;
      if (/^(img|Image|SmartImage)$/.test(tagName(open.tagName)) && (literal(attrs.get("alt")) ?? "x") !== "") return true;
      if (ts.isJsxElement(c) && hasName(c)) return true;
    }
    if (ts.isJsxFragment(c) && hasName(c)) return true;
  }
  return false;
}

/** Accessibility findings of one .tsx/.jsx file. */
export function a11yFindingsOf(file: GenFile): AuditFinding[] {
  if (!/\.(tsx|jsx)$/.test(file.path)) return [];
  const sf = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: AuditFinding[] = [];
  const add = (node: ts.Node, rule: A11yRule) => out.push({ file: file.path, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, rule, message: MESSAGES[rule], blocking: BLOCKING.has(rule) });
  const labelTargets = new Set<string>();
  let dynamicLabels = false;
  let headings = 0;
  const visit = (n: ts.Node) => {
    if (ts.isJsxAttribute(n) && n.name.getText() === "htmlFor") {
      const v = literal(n);
      if (v === null) dynamicLabels = true;
      else labelTargets.add(v);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);

  const walk = (n: ts.Node, ancestors: string[]) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const open = ts.isJsxElement(n) ? n.openingElement : n;
      const tag = tagName(open.tagName);
      const { attrs, spread } = attrsOf(open);
      const named = attrs.has("aria-label") || attrs.has("aria-labelledby") || attrs.has("title");
      if (tag === "h1" || tag === "PageHeader") headings++;
      if (!spread) {
        if ((tag === "img" || tag === "Image") && !attrs.has("alt")) add(open, "img-alt");
        if (CONTROL_TAGS.has(tag) && !NOT_LABELLED_INPUT_TYPES.has(literal(attrs.get("type")) ?? "")) {
          const id = attrs.get("id");
          const idValue = literal(id);
          const labelled = named || ancestors.includes("label") || ancestors.includes("Field") || (id && (idValue === null ? true : labelTargets.has(idValue) || dynamicLabels));
          if (!labelled) add(open, "control-label");
        }
        if ((tag === "button" || tag === "Button") && !named && !hasName(n)) add(open, "button-name");
        if ((tag === "a" || tag === "Link" || tag === "ButtonLink") && !named && !hasName(n)) add(open, "link-name");
        const tab = literal(attrs.get("tabIndex"));
        if (tab !== null && Number(tab) > 0) add(open, "tabindex-positive");
        if (tag === "html" && !attrs.has("lang")) add(open, "html-lang");
        if ((tag === "div" || tag === "span" || tag === "li") && attrs.has("onClick") && !attrs.has("role") && !attrs.has("onKeyDown") && literal(attrs.get("aria-hidden")) !== "true") add(open, "clickable-element");
      }
      const next = [...ancestors, tag];
      if (ts.isJsxElement(n)) for (const c of n.children) walk(c, next);
      ts.forEachChild(open, (c) => walk(c, ancestors)); // expressions inside attributes (e.g. footer={<Button/>})
      return;
    }
    ts.forEachChild(n, (c) => walk(c, ancestors));
  };
  walk(sf, []);
  if (/(^|\/)app\/(.+\/)?page\.(tsx|jsx)$/.test(file.path) && headings === 0 && !/\bh1\b|PageHeader|Hero/i.test(file.content)) {
    out.push({ file: file.path, line: 1, rule: "page-heading", message: MESSAGES["page-heading"], blocking: false });
  }
  return out;
}

/** Accessibility findings of a project: only files the AI wrote (Build_Core's own files are tested on their own). */
export function a11yFindings(files: GenFile[]): AuditFinding[] {
  const owned = fixerProtectedPaths();
  return files.filter((f) => !owned.has(f.path)).flatMap(a11yFindingsOf);
}

/** The blocking accessibility findings as errors for the Fixer (like a failed type check: file, line, what to do). */
export function a11yErrors(findings: AuditFinding[]): BuildError[] {
  return findings.filter((f) => f.blocking).map((f) => ({ step: "accessibility", file: f.file, line: f.line, code: f.rule, message: f.message, fixable: true }));
}

// ---------------------------------------------------------------------------------------------------------------------- SEO
export function seoFindings(files: GenFile[]): AuditFinding[] {
  const out: AuditFinding[] = [];
  const get = (p: string) => files.find((f) => f.path === p);
  const layout = get("app/layout.tsx");
  if (layout && !/export\s+(const\s+metadata\b|async\s+function\s+generateMetadata\b|function\s+generateMetadata\b)/.test(layout.content)) {
    out.push({ file: layout.path, line: 1, rule: "seo-metadata", message: "The root layout has no metadata (title, description). Export const metadata: Metadata = { title: { default, template }, description, openGraph }.", blocking: false });
  } else if (layout && !/description\s*:/.test(layout.content)) {
    out.push({ file: layout.path, line: 1, rule: "seo-description", message: "The site has no description in its metadata (shown by search engines under the title).", blocking: false });
  }
  for (const p of ["app/sitemap.ts", "app/robots.ts"]) if (!get(p)) out.push({ file: p, line: 1, rule: "seo-metadata", message: `${p} is missing (search engines use it to find the pages).`, blocking: false });
  return out;
}

// -------------------------------------------------------------------------------------------------------------- performance
export type PageWeight = { route: string; firstLoadKb: number };
const kb = (n: string, unit: string) => {
  const v = Number(n);
  return unit === "MB" ? v * 1024 : unit === "kB" ? v : v / 1024;
};
/** The "First Load JS" of every page, from the route table `next build` prints (it is in the sandbox report's build step). */
export function pageWeights(buildOutput: string): PageWeight[] {
  const out: PageWeight[] = [];
  for (const line of buildOutput.replace(/\r/g, "").split("\n")) {
    const m = /^[\s│├└┌┬─]*[○●ƒλ◐]?\s*(\/[^\s]*)\s+(?:[\d.]+\s*(?:B|kB|MB)\s+)?([\d.]+)\s*(B|kB|MB)\s*$/.exec(line);
    if (m && !m[1].startsWith("/_") && !/^\/api(\/|$)/.test(m[1])) out.push({ route: m[1], firstLoadKb: Math.round(kb(m[2], m[3]) * 10) / 10 });
  }
  return out;
}

export const DEFAULT_PAGE_BUDGET_KB = 250;
export const pageBudgetKb = (env: Record<string, string | undefined> = process.env) => Math.max(100, Number(env.PAGE_BUDGET_KB) || DEFAULT_PAGE_BUDGET_KB);

// ------------------------------------------------------------------------------------------------------------------ summary
export type SiteAudit = {
  accessibility: { blocking: number; warnings: number; findings: AuditFinding[] };
  seo: { findings: AuditFinding[] };
  performance: { budgetKb: number; measured: boolean; pages: PageWeight[]; overBudget: PageWeight[] };
};

export function siteAudit(files: GenFile[], report: RunnerReport | null, env: Record<string, string | undefined> = process.env): SiteAudit {
  const a = a11yFindings(files);
  const budgetKb = pageBudgetKb(env);
  const build = report?.steps.find((s) => s.name === "build" && s.status === "ok");
  const pages = build ? pageWeights(build.output ?? "") : [];
  return {
    accessibility: { blocking: a.filter((f) => f.blocking).length, warnings: a.filter((f) => !f.blocking).length, findings: a.slice(0, 40) },
    seo: { findings: seoFindings(files) },
    performance: { budgetKb, measured: pages.length > 0, pages, overBudget: pages.filter((p) => p.firstLoadKb > budgetKb) },
  };
}

export function auditMarkdown(a: SiteAudit): string {
  const lines = ["## Accessibility, SEO and speed", ""];
  lines.push(a.accessibility.blocking ? `- Accessibility: **${a.accessibility.blocking} problem(s) that must be fixed**` : "- Accessibility: the basic WCAG checks pass (alt texts, labels, button and link names, keyboard order, page language)");
  if (a.accessibility.warnings) lines.push(`- ${a.accessibility.warnings} accessibility hint(s): ${[...new Set(a.accessibility.findings.filter((f) => !f.blocking).map((f) => f.rule))].join(", ")}`);
  lines.push(a.seo.findings.length ? `- SEO: ${a.seo.findings.map((f) => f.message).join(" ")}` : "- SEO: site metadata, page titles, sitemap and robots are in place");
  if (a.performance.measured) {
    lines.push(a.performance.overBudget.length ? `- Speed: ${a.performance.overBudget.map((p) => `${p.route} loads ${p.firstLoadKb} kB of JavaScript`).join(", ")} (budget ${a.performance.budgetKb} kB)` : `- Speed: every page is within the ${a.performance.budgetKb} kB JavaScript budget (largest ${Math.max(...a.performance.pages.map((p) => p.firstLoadKb))} kB)`);
  } else lines.push("- Speed: not measured (the production build did not run)");
  for (const f of a.accessibility.findings.slice(0, 15)) lines.push(`  - ${f.blocking ? "must fix" : "hint"}: ${f.file}:${f.line} ${f.message}`);
  return lines.join("\n");
}

/** The blocking accessibility findings of the frontend, for the one-pass quality repair (one finding per file and rule). */
export function a11yIssues(frontend: string): { file: string; message: string }[] {
  const seen = new Map<string, { file: string; message: string; lines: number[] }>();
  for (const f of a11yFindings(parseFiles(frontend, "app/page.tsx")).filter((x) => x.blocking)) {
    const key = f.file + "|" + f.rule;
    const hit = seen.get(key) ?? { file: f.file, message: f.message, lines: [] };
    hit.lines.push(f.line);
    seen.set(key, hit);
  }
  return [...seen.values()].map((h) => ({ file: h.file, message: `Accessibility (line ${h.lines.slice(0, 6).join(", ")}): ${h.message}` }));
}
