// Phone checks of an App build (lib/app-mode.ts), read from the code before any sandbox time is spent. They find the bugs that
// only show on a phone, which a check in a desktop-sized browser never sees:
//   app-input-zoom       a form field with text under 16px: iPhone zooms the whole screen in when it is tapped
//   app-viewport-height  h-screen / 100vh: on a phone it is taller than the visible screen, so the bottom of the screen and
//                        the tab bar's neighbours hide behind the browser bar (dvh is the visible height)
//   app-hover-only       a button or link that only appears on hover: a phone cannot hover, so it can never be used
//   app-fixed-width      a fixed width over 430px (not in a scroll box): the screen scrolls sideways on every phone
// Each is certain and the Fixer can always repair it, so like the blocking accessibility rules they go to the Fixer first (at
// most APP_REPAIR_ROUNDS rounds, see lib/build/verify-loop.ts). The files the Fixer may not change are not checked.
import ts from "typescript";
import type { GenFile } from "@/lib/files";
import type { BuildError } from "@/lib/build/verify-types";
import { fixerProtectedPaths } from "@/lib/project";

export type AppRule = "app-input-zoom" | "app-viewport-height" | "app-hover-only" | "app-fixed-width";
export type AppFinding = { file: string; line: number; rule: AppRule; message: string };

export const APP_RULE_MESSAGES: Record<AppRule, string> = {
  "app-input-zoom": "Form field with text smaller than 16px: on an iPhone the whole screen zooms in when it is tapped. Use text-base (16px) on phones, e.g. \"text-base sm:text-sm\".",
  "app-viewport-height": "h-screen / 100vh is taller than the visible screen on a phone (the browser bar covers the bottom). Use the dynamic viewport height: min-h-dvh / h-dvh (or 100dvh in CSS).",
  "app-hover-only": "This button or link only appears on hover, and a phone cannot hover. Show it on phones and hide it only on larger screens, e.g. \"opacity-100 md:opacity-0 md:group-hover:opacity-100\" (and add group-focus-within:opacity-100).",
  "app-fixed-width": "A fixed width over 430px makes the screen scroll sideways on every phone. Use w-full with a max width (e.g. w-full max-w-xl), or put it in a box with overflow-x-auto.",
};

const FIELD_TAGS = new Set(["input", "textarea", "select", "Input", "Textarea", "Select"]);
const NOT_TEXT_INPUTS = new Set(["checkbox", "radio", "range", "hidden", "submit", "button", "reset", "image", "file", "color"]);
const INTERACTIVE = /^(button|a|Link|Button)$/;
const SCROLL_BOX = /(^|\s)(overflow-x-auto|overflow-auto|overflow-x-scroll|overflow-scroll)(\s|$)/;
const MAX_PHONE_PX = 430;

/** The fixed class text of a className value: string literals and the fixed parts of template strings and cn("...") calls. */
function classText(attr: ts.JsxAttribute | undefined): string {
  const init = attr?.initializer;
  if (!init) return "";
  const parts: string[] = [];
  const take = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) parts.push(n.text);
    else if (ts.isTemplateExpression(n)) {
      parts.push(n.head.text);
      for (const sp of n.templateSpans) {
        take(sp.expression);
        parts.push(sp.literal.text);
      }
    } else ts.forEachChild(n, take);
  };
  take(init);
  return parts.join(" ");
}
/** Classes without a variant (sm:, hover:, ...): what a phone gets. */
const baseClasses = (cls: string) => cls.split(/\s+/).filter((c) => c && !c.includes(":"));
const pxOf = (v: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(v);
  return m ? Number(m[1]) * (m[2] === "rem" ? 16 : 1) : null;
};
function smallText(cls: string): boolean {
  return baseClasses(cls).some((c) => c === "text-xs" || c === "text-sm" || ((/^text-\[(.+)\]$/.exec(c) && (pxOf(/^text-\[(.+)\]$/.exec(c)![1]) ?? 99) < 16)));
}
function tooWide(cls: string): boolean {
  return baseClasses(cls).some((c) => {
    const m = /^(?:min-)?w-\[(.+)\]$/.exec(c);
    const px = m ? pxOf(m[1]) : null;
    return px !== null && px > MAX_PHONE_PX;
  });
}
function hoverOnly(cls: string): boolean {
  const all = cls.split(/\s+/);
  const base = baseClasses(cls);
  const focusShows = all.some((c) => /^(group-focus-within|focus-within|focus|focus-visible|group-focus):(opacity-100|block|flex|inline-flex|visible)$/.test(c));
  if (focusShows) return false;
  const fades = base.includes("opacity-0") && all.includes("group-hover:opacity-100");
  const hides = (base.includes("hidden") || base.includes("invisible")) && all.some((c) => /^group-hover:(block|flex|inline-flex|grid|visible)$/.test(c));
  return fades || hides;
}

/** Phone findings of one .tsx/.jsx/.css file. */
export function appFindingsOf(file: GenFile): AppFinding[] {
  const out: AppFinding[] = [];
  const lineOf = (index: number) => file.content.slice(0, index).split("\n").length;
  if (/\.css$/.test(file.path)) {
    for (const m of file.content.matchAll(/(?:^|[^d\w])100vh\b/g)) out.push({ file: file.path, line: lineOf(m.index ?? 0), rule: "app-viewport-height", message: APP_RULE_MESSAGES["app-viewport-height"] });
    return out;
  }
  if (!/\.(tsx|jsx)$/.test(file.path)) return out;
  const sf = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const add = (node: ts.Node, rule: AppRule) => out.push({ file: file.path, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, rule, message: APP_RULE_MESSAGES[rule] });
  const seenHeight = new Set<number>();

  const visit = (n: ts.Node, inScrollBox: boolean) => {
    let scroll = inScrollBox;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const open = ts.isJsxElement(n) ? n.openingElement : n;
      const tag = open.tagName.getText();
      const attrs = new Map<string, ts.JsxAttribute>();
      for (const p of open.attributes.properties) if (ts.isJsxAttribute(p)) attrs.set(p.name.getText(), p);
      const cls = classText(attrs.get("className"));
      if (cls) {
        if (FIELD_TAGS.has(tag)) {
          const typeAttr = attrs.get("type")?.initializer;
          const type = typeAttr && ts.isStringLiteral(typeAttr) ? typeAttr.text : "text";
          if (!NOT_TEXT_INPUTS.has(type) && smallText(cls)) add(open, "app-input-zoom");
        }
        if (!inScrollBox && tooWide(cls)) add(open, "app-fixed-width");
        if (hoverOnly(cls)) {
          const kids = ts.isJsxElement(n) ? n.children : [];
          const hasControl = INTERACTIVE.test(tag) || kids.some((k) => (ts.isJsxElement(k) || ts.isJsxSelfClosingElement(k)) && INTERACTIVE.test((ts.isJsxElement(k) ? k.openingElement : k).tagName.getText()));
          if (hasControl) add(open, "app-hover-only");
        }
        if (SCROLL_BOX.test(cls)) scroll = true;
        const line = sf.getLineAndCharacterOfPosition(open.getStart(sf)).line + 1;
        if (baseClasses(cls).some((c) => /^(min-|max-)?h-screen$/.test(c) || c === "h-[100vh]" || c === "min-h-[100vh]") && !seenHeight.has(line)) {
          seenHeight.add(line);
          add(open, "app-viewport-height");
        }
      }
    }
    ts.forEachChild(n, (c) => visit(c, scroll));
  };
  visit(sf, false);
  return out;
}

/** The phone findings of an App build's files (the files the Fixer may not change are left out). */
export function appFindings(files: readonly GenFile[]): AppFinding[] {
  const owned = fixerProtectedPaths("My App", files);
  return files.filter((f) => !owned.has(f.path)).flatMap(appFindingsOf);
}

/** The findings as errors for the Fixer (like a failed type check: file, line, what to do). */
export function appErrors(findings: readonly AppFinding[]): BuildError[] {
  return findings.map((f) => ({ step: "phone", file: f.file, line: f.line, code: f.rule, message: f.message, fixable: true }));
}
