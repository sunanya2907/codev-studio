// A repair that needs no AI: a page passes a prop that one of the PLATFORM's components (components/ui/*, the blocks, the India
// pack ...) does not have. The Fixer may not change those components, so the only fix is in the page, and it is always the same:
// leave the prop out. Done here in code, instantly and for free, so an unexpected prop name never costs a repair round.
// (The Sunrise Bakery build of Dec 23 2026 had ~140 such errors; the Fixer repaired 25 a round and ran out of rounds.)
//
// Safe by design: only attributes of elements whose tag is IMPORTED from a platform-owned file are touched; only props that the
// component's own props type does not declare (or that tsc names); never event handlers (onClick ...), href, children, key or
// ref, never a {...spread}: those change what the page does, so they stay for the Fixer.
import ts from "typescript";
import { posix } from "node:path";
import type { GenFile } from "@/lib/files";
import type { BuildError } from "@/lib/build/verify-types";

export type PropFix = { file: string; line: number; tag: string; props: string[] };

const NAMED_PROP = /Property '([A-Za-z_$][\w$]*)' does not exist on type 'IntrinsicAttributes/g;
const NEVER = /^(on[A-Z].*|href|children|key|ref)$/;

const resolve = (spec: string, from: string, paths: Set<string>): string | null => {
  const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? posix.join(posix.dirname(from), spec) : null;
  if (!base) return null;
  return ["", ".tsx", ".ts", "/index.tsx", "/index.ts"].map((x) => base + x).find((p) => paths.has(p)) ?? null;
};

const sourceOf = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") || path.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** The names imported in a file: local name -> { path of the platform file, exported name ("default" for a default import) }. */
function platformImports(sf: ts.SourceFile, from: string, paths: Set<string>, owned: Set<string>): Map<string, { path: string; name: string }> {
  const out = new Map<string, { path: string; name: string }>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause || st.importClause.isTypeOnly) continue;
    const path = resolve(st.moduleSpecifier.text, from, paths);
    if (!path || !owned.has(path)) continue;
    if (st.importClause.name) out.set(st.importClause.name.text, { path, name: "default" });
    const nb = st.importClause.namedBindings;
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if (!el.isTypeOnly) out.set(el.name.text, { path, name: (el.propertyName ?? el.name).text });
  }
  return out;
}

/**
 * The prop names a component of a platform file declares, or null when they cannot be known for sure (the props come from
 * elsewhere, e.g. ButtonHTMLAttributes: then only the props tsc names are left out).
 */
export function declaredProps(fileText: string, path: string, exportName: string): Set<string> | null {
  const sf = sourceOf(path, fileText);
  const aliases = new Map<string, ts.TypeNode>();
  for (const st of sf.statements) {
    if (ts.isTypeAliasDeclaration(st)) aliases.set(st.name.text, st.type);
    if (ts.isInterfaceDeclaration(st) && !st.heritageClauses?.length) aliases.set(st.name.text, ts.factory.createTypeLiteralNode(st.members as unknown as ts.TypeElement[]));
  }
  const members = (t: ts.TypeNode | undefined, depth = 0): Set<string> | null => {
    if (!t || depth > 4) return null;
    if (ts.isTypeLiteralNode(t)) {
      const s = new Set<string>();
      for (const m of t.members) if (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) s.add(m.name.text);
      return s;
    }
    if (ts.isIntersectionTypeNode(t)) {
      const all = new Set<string>();
      for (const part of t.types) {
        const s = members(part, depth + 1);
        if (!s) return null;
        s.forEach((x) => all.add(x));
      }
      return all;
    }
    if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && aliases.has(t.typeName.text)) return members(aliases.get(t.typeName.text), depth + 1);
    if (ts.isParenthesizedTypeNode(t)) return members(t.type, depth + 1);
    return null;
  };
  let fn: ts.FunctionDeclaration | undefined;
  for (const st of sf.statements) {
    if (!ts.isFunctionDeclaration(st)) continue;
    const mods = ts.getModifiers(st) ?? [];
    const exported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (exported && ((exportName === "default" && isDefault) || st.name?.text === exportName)) fn = st;
  }
  const param = fn?.parameters[0];
  if (!fn) return null;
  if (!param) return new Set();
  return members(param.type);
}

/**
 * Leaves out the props that platform components do not have, where the errors point. Returns the changed files (path -> new
 * content), the errors this settles and what was done. Files that do not parse, or errors it cannot place, are left alone.
 */
export function stripUnknownPlatformProps(files: GenFile[], errors: BuildError[], owned: Set<string>): { changed: Map<string, string>; settled: Set<BuildError>; fixes: PropFix[] } {
  const paths = new Set(files.map((f) => f.path));
  const text = new Map(files.map((f) => [f.path, f.content] as const));
  const changed = new Map<string, string>();
  const settled = new Set<BuildError>();
  const fixes: PropFix[] = [];
  const declaredCache = new Map<string, Set<string> | null>();

  const byFile = new Map<string, BuildError[]>();
  for (const e of errors) {
    if (e.code !== "TS2322" || !e.file || !e.line || owned.has(e.file) || !text.has(e.file) || !/\.(tsx|jsx)$/.test(e.file)) continue;
    byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  }

  for (const [file, errs] of byFile) {
    const src = text.get(file)!;
    let sf: ts.SourceFile;
    try {
      sf = sourceOf(file, src);
    } catch {
      continue;
    }
    const imports = platformImports(sf, file, paths, owned);
    if (!imports.size) continue;
    const cuts: { start: number; end: number }[] = [];
    const elements: (ts.JsxOpeningElement | ts.JsxSelfClosingElement)[] = [];
    const walk = (n: ts.Node) => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) elements.push(n);
      n.forEachChild(walk);
    };
    walk(sf);
    const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

    for (const e of errs) {
      const line = e.line ?? 0;
      // the element on that line whose tag starts there (tsc puts excess-prop errors on the tag), or whose attribute starts there
      const onLine = elements.filter((el) => lineOf(el.tagName.getStart(sf)) === line || el.attributes.properties.some((a) => lineOf(a.getStart(sf)) === line));
      const col = e.column ? sf.getPositionOfLineAndCharacter(line - 1, e.column - 1) : -1;
      const el = onLine.find((x) => col >= x.getStart(sf) && col <= x.getEnd()) ?? (onLine.length === 1 ? onLine[0] : undefined);
      if (!el || !ts.isIdentifier(el.tagName)) continue;
      const imp = imports.get(el.tagName.text);
      if (!imp) continue;
      const key = imp.path + "#" + imp.name;
      if (!declaredCache.has(key)) declaredCache.set(key, declaredProps(text.get(imp.path) ?? "", imp.path, imp.name));
      const declared = declaredCache.get(key);
      const named = new Set([...e.message.matchAll(NAMED_PROP)].map((m) => m[1]));
      const attrs = el.attributes.properties.filter((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && ts.isIdentifier(a.name));
      // tsc puts the error on the tag or on the first prop the component does not have. That is an "unknown prop" error: every prop
      // the component does not declare goes. An error on a prop it DOES declare means a wrong value: only a plain text value
      // (variant="accent") is left out; a prop with an expression may be needed, so that one stays for the Fixer.
      const at = attrs.find((a) => col >= a.getStart(sf) && col < a.getEnd());
      const known = (n: string) => !!declared && declared.has(n);
      const unknownAt = !at || named.has((at.name as ts.Identifier).text) || (!!declared && !known((at.name as ts.Identifier).text));
      let drop: ts.JsxAttribute[];
      if (unknownAt) drop = attrs.filter((a) => { const n = (a.name as ts.Identifier).text; return !NEVER.test(n) && (named.has(n) || (!!declared && !known(n))); });
      else if (at && at.initializer && ts.isStringLiteral(at.initializer) && !NEVER.test((at.name as ts.Identifier).text)) drop = [at];
      else continue;
      if (!drop.length) continue;
      // every prop that made this error must go, or the error stays: then leave it all to the Fixer
      const leftNamed = [...named].filter((n) => !drop.some((a) => (a.name as ts.Identifier).text === n));
      if (leftNamed.length) continue;
      for (const a of drop) cuts.push({ start: a.getFullStart(), end: a.getEnd() });
      settled.add(e);
      fixes.push({ file, line, tag: el.tagName.text, props: drop.map((a) => (a.name as ts.Identifier).text) });
    }
    if (!cuts.length) continue;
    const unique = [...new Map(cuts.map((c) => [c.start + ":" + c.end, c])).values()].sort((a, b) => b.start - a.start);
    let out = src;
    for (const c of unique) out = out.slice(0, c.start) + out.slice(c.end);
    changed.set(file, out);
  }
  return { changed, settled, fixes };
}
