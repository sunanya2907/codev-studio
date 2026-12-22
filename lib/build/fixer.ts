// The Fixer agent: gets what the sandbox found wrong and returns ONLY the files it changed.
import { posix } from "node:path";
import { contractSections } from "@/lib/contract";
import type { GenFile } from "@/lib/files";
import { PINNED_VERSIONS } from "@/lib/scaffold";
import { fixerProtectedPaths } from "@/lib/project";
import { applyFixes, type FixResult, type Parts } from "@/lib/build/fixes";
import type { CallAI } from "@/lib/build/ai-call";
import type { BuildError } from "@/lib/build/verify-types";

const CONTEXT_BUDGET = 140_000; // characters of file content shown to the model
const SCHEMA_PATH = "prisma/schema.prisma";

export type FixerInput = {
  spec: string;
  errors: BuildError[];
  /** Every file of the assembled project (including scaffold files: they are shown read-only when an error points at them). */
  files: GenFile[];
  /** 0 = first repair; later rounds say that earlier attempts were not enough. */
  attempt: number;
  /** Files the previous answer tried to change but were refused. */
  rejected?: { path: string; reason: string }[];
};

/** The project's own files that a file imports ("@/components/Navbar", "./Card"). */
function importsOf(path: string, byPath: Map<string, GenFile>): string[] {
  const out: string[] = [];
  for (const m of byPath.get(path)!.content.matchAll(/(?:\bfrom|\bimport\s*\()\s*["']((?:@|\.{1,2})\/[^"']+)["']/g)) {
    const base = m[1].startsWith("@/") ? m[1].slice(2) : posix.join(posix.dirname(path), m[1]);
    const hit = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts"].map((x) => base + x).find((p) => byPath.has(p));
    if (hit) out.push(hit);
  }
  return out;
}

/** The page and the layouts around it: "app/shop/page.tsx" -> itself, "app/layout.tsx", "app/shop/layout.tsx". */
function pageAndLayouts(path: string): string[] {
  const dirs = posix.dirname(path).split("/");
  return [path, ...dirs.map((_, i) => `${dirs.slice(0, i + 1).join("/")}/layout.tsx`)];
}

/** Which files the model gets to see: the ones the errors point at, the schema, and the files they import when it is obvious. */
export function selectContext(files: GenFile[], errors: BuildError[], budget = CONTEXT_BUDGET): GenFile[] {
  const byPath = new Map(files.map((f) => [f.path, f] as const));
  const wanted: string[] = [];
  const add = (p?: string) => {
    if (p && byPath.has(p) && !wanted.includes(p)) wanted.push(p);
  };
  for (const e of errors) add(e.file);
  // "Cannot find module '@/components/Banner'" -> show the importing file (already added) and any similarly named existing file
  for (const e of errors) {
    const m = /Cannot find module '@\/([^']+)'|Module not found: Can't resolve '@\/([^']+)'/.exec(e.message);
    const wantedImport = m?.[1] ?? m?.[2];
    if (wantedImport) for (const f of files) if (f.path.replace(/\.(tsx?|jsx?)$/, "").endsWith(wantedImport.split("/").pop() ?? "§")) add(f.path);
  }
  // the schema matters for every database-related error, and it is small
  const dbRelated = errors.some((e) => /prisma|db\.|PrismaClient|does not exist on type|model|schema|seed/i.test(e.message) || e.file === SCHEMA_PATH);
  if (dbRelated || errors.length) add(SCHEMA_PATH);
  // What a person sees is mostly written in the page's components and layouts (the Navbar with the cart badge, the Add button), so a
  // browser finding shows two levels of imports. They come last: they never push out a file that an error names.
  let level = errors.flatMap((e) => (e.step === "browser" && e.file ? pageAndLayouts(e.file) : [])).filter((p) => byPath.has(p));
  level.forEach(add);
  for (let depth = 0; depth < 2; depth++) {
    level = [...new Set(level.flatMap((p) => importsOf(p, byPath)))];
    level.forEach(add);
  }

  const out: GenFile[] = [];
  let used = 0;
  for (const p of wanted) {
    const f = byPath.get(p)!;
    if (used + f.content.length > budget) continue; // never cut a file in the middle: the model would "repair" a fragment
    out.push(f);
    used += f.content.length;
  }
  return out;
}

/** Added to the prompt only when the errors are security findings: how to fix them with the platform's own helpers. */
const SECURITY_RULES = [
  "",
  "SECURITY FINDINGS: the errors marked [security] come from REAL attacks sent to the running site, and the ones marked [secrets] from a scan of the code. Fix them with the platform's helpers (already in the project, do not rewrite them):",
  "- lib/session.ts: requireAdmin(req) returns the admin user or null, getCurrentUser(req) returns the signed-in user or null, unauthorized() and forbidden() build the 401 and 403 answers. Every route under /api/admin/ must call requireAdmin FIRST and return unauthorized() when it gives null. A route that only checks that a cookie exists is broken: the cookie must be verified (requireAdmin and getCurrentUser do that).",
  "- lib/security.ts: rateLimit(key, max, windowMs) returns { ok, retryAfter }. In every login, register and forgot-password route call it first, for example rateLimit('login:' + clientIp(req), 5, 60_000), and answer with tooMany(retryAfter) (a 429) when ok is false. safeRedirect(target, fallback) must be used for ANY redirect whose target comes from the request (next, redirect, returnTo ...). sameOrigin(req) checks the origin.",
  "- Never return password hashes: select only the safe fields (id, email, name, role ...) or remove passwordHash before returning a user.",
  "- Never put request data into HTML: no dangerouslySetInnerHTML with user input; render it as text so React escapes it.",
  "- A wrong password must never create a session. Secrets and keys come from process.env, never from source code.",
  "",
].join("\n");

export function fixerPrompt(input: FixerInput): string {
  const security = input.errors.some((e) => e.step === "security" || e.step === "secrets") ? SECURITY_RULES : "";
  const owned = [...fixerProtectedPaths(undefined, input.files)];
  const context = selectContext(input.files, input.errors);
  const shown = new Set(context.map((f) => f.path));
  const notShown = input.errors.filter((e) => e.file && !shown.has(e.file) && input.files.some((f) => f.path === e.file));
  const allowedPackages = ["next", "react", "react-dom", "@prisma/client", "bcryptjs", "jose", "lucide-react", "zod"].filter((p) => p in PINNED_VERSIONS);
  const errorLines = input.errors
    .map((e, i) => `${i + 1}. ${e.file ? `${e.file}${e.line ? `:${e.line}${e.column ? `:${e.column}` : ""}` : ""}` : "(no file)"} [${e.step}${e.code ? " " + e.code : ""}] ${e.message}`)
    .join("\n");

  return `You are Agent 7, the Fixer: a senior engineer who repairs a generated Next.js 15 (App Router) + TypeScript (strict) + Tailwind CSS + Prisma 5 + PostgreSQL project that FAILED its automatic verification (install, schema, type check, production build, and opening every page). The errors below were produced by the real tools, not guessed.

RULES
1. Fix ONLY what the errors describe, with the smallest change that makes the code correct. Do not redesign, do not remove features or pages, do not rename routes, do not rewrite unrelated code.
2. Return ONLY the files you changed or created, each one COMPLETE (never a fragment, never "rest unchanged"), in exactly this format and nothing else (no explanations, no markdown fences):
=== FILE: path/to/file.tsx ===
<full content of the file>
3. These files belong to the platform and will be REFUSED if you return them: ${owned.join(", ")}. If an error seems to come from one of them, fix the code that uses it instead.
4. The only packages that exist are: ${allowedPackages.join(", ")} (plus Node and the browser). You cannot install anything: if code imports another package, rewrite it without that package.
5. A component that uses hooks (useState, useEffect, useRouter, useSearchParams, ...), event handlers or browser APIs needs "use client" as the very first line. A page that calls useSearchParams must render that part inside <Suspense>. Do not put "use client" on files that export metadata.
6. Prisma: use only the model and field names that exist in prisma/schema.prisma (shown below). When code and schema disagree, change the code, unless the product contract clearly needs something the schema lacks.
7. prisma/schema.prisma must keep a model User with id, email (unique), name, passwordHash and role (String): the platform's seed script needs exactly that. Keep the generator "prisma-client-js" and the datasource provider "postgresql" with url env("DATABASE_URL") unchanged.
8. A page or API route that crashes at runtime must be fixed in that file: never assume a fetch returned data (use optional chaining and defaults), never assume a list is not empty.
9. Keep every existing export that other files rely on (default page components, GET / POST / PUT / DELETE handlers).
${security}${input.attempt >= 1 ? `\nEarlier repair attempts did not fully work, so the errors below are what REMAINS. Look carefully at imports, exact types and file paths before you answer.\n` : ""}${input.rejected?.length ? `\nYour previous answer contained files that were refused: ${input.rejected.map((r) => `${r.path} (${r.reason})`).join("; ")}. Do not repeat that.\n` : ""}
ERRORS (${input.errors.length})
${errorLines}
${notShown.length ? `\n(The files for these errors are too large to show: ${[...new Set(notShown.map((e) => e.file))].join(", ")}. Return a complete corrected file only if you are certain of it.)\n` : ""}
CURRENT FILES
${context.map((f) => `=== FILE: ${f.path} ===\n${f.content}`).join("\n\n")}

ALL FILES OF THE PROJECT (paths only, so you know what exists)
${input.files.map((f) => f.path).join("\n")}

PRODUCT CONTRACT (data model, API, pages)
${(contractSections(input.spec) || input.spec).slice(0, 14_000)}`;
}

/** Asks the Fixer and applies its answer. Throws only when the AI itself is unavailable. */
export async function requestFix(callAI: CallAI, parts: Parts, input: FixerInput, appName?: string): Promise<FixResult & { answerChars: number }> {
  const answer = await callAI(fixerPrompt(input), {
    // Round 3 and later: a stronger model, when AI_ROUTING defines one for "fixer-strong" (otherwise the same chain).
    agent: input.attempt >= 2 ? "fixer-strong" : "fixer",
    thinkingBudget: input.attempt >= 2 ? 4096 : 2048,
  });
  const result = applyFixes(parts, answer, appName);
  return { ...result, answerChars: answer.length };
}
