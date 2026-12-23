// The Fixer agent: gets what the sandbox found wrong and returns ONLY the files it changed.
//
// One round of repairs is split into small, focused requests (planFixes): errors that come from ONE shared file (a component, a
// helper, the types, a module that is imported but missing) are fixed first, at the root, and every request changes at most 3
// files. One big request for 25 errors in 10 files used to be cut off at the output limit and to patch symptoms in the pages
// while the broken shared file stayed broken, round after round.
import { posix } from "node:path";
import { contractSections } from "@/lib/contract";
import type { GenFile } from "@/lib/files";
import { PINNED_VERSIONS } from "@/lib/scaffold";
import { fixerProtectedPaths } from "@/lib/project";
import { applyFixes, type FixResult, type Parts } from "@/lib/build/fixes";
import type { CallAI } from "@/lib/build/ai-call";
import { askWithCutInfo, dropCutFile, withoutFiles } from "@/lib/build/truncation";
import { parseFiles } from "@/lib/files";
import type { BuildError } from "@/lib/build/verify-types";
import { stripUnknownPlatformProps } from "@/lib/build/platform-props";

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
  /** The files this request should change (at most FIXER_FILES_PER_REQUEST). Empty or missing: whatever the errors need. */
  focus?: string[];
  /** The last repair round did not reduce the errors: rewrite the failing files cleanly instead of patching them again. */
  rewrite?: boolean;
  /** Every error of the check (errors is capped for the AI): the repairs done in code take all of them at once. */
  allErrors?: BuildError[];
};

/** Files one Fixer request may change. */
export const FIXER_FILES_PER_REQUEST = 3;
/** Fixer requests in one repair round; errors left over are repaired in the next round. */
export const FIXER_MAX_REQUESTS = 4;

const MODULE_RE = /Cannot find module '(@\/[^']+|\.{1,2}\/[^']+)'|Module not found: Can't resolve '(@\/[^']+|\.{1,2}\/[^']+)'|Module '"(@\/[^"]+|\.{1,2}\/[^"]+)"' has no exported member/;

/** The project file a module specifier points at ("@/components/Navbar" from anywhere, "./Card" from the importing file). */
function resolveModule(spec: string, from: string | undefined, paths: Set<string>): { path: string; exists: boolean } {
  const base = spec.startsWith("@/") ? spec.slice(2) : posix.join(posix.dirname(from ?? "app/page.tsx"), spec);
  const hit = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts"].map((x) => base + x).find((p) => paths.has(p));
  return hit ? { path: hit, exists: true } : { path: /\.(tsx?|jsx?)$/.test(base) ? base : `${base}.tsx`, exists: false };
}

/** A file that other files build on (not a page or route of its own). */
const isSharedPath = (p: string) => /^(lib|components|hooks|types|utils|context|store)\//.test(p) || /(^|\/)layout\.tsx$/.test(p);

export type FixGroup = { focus: string[]; errors: BuildError[]; root: boolean };

/**
 * How one round of errors is split into Fixer requests: first one request per shared ROOT file that several errors come from
 * (a missing or broken component, helper or types file), then the remaining errors by file, at most FIXER_FILES_PER_REQUEST files
 * per request, and at most FIXER_MAX_REQUESTS requests in all (the rest waits for the next round).
 */
export function planFixes(files: GenFile[], errors: BuildError[], perRequest = FIXER_FILES_PER_REQUEST, maxRequests = FIXER_MAX_REQUESTS): FixGroup[] {
  const paths = new Set(files.map((f) => f.path));
  // the root of each error: the module it complains about, or its own file
  const rootOf = (e: BuildError): { path: string; viaImport: boolean } => {
    const m = MODULE_RE.exec(e.message);
    const spec = m?.[1] ?? m?.[2] ?? m?.[3];
    if (spec) return { path: resolveModule(spec, e.file, paths).path, viaImport: true };
    return { path: e.file ?? "(no file)", viaImport: false };
  };
  const byRoot = new Map<string, { errors: BuildError[]; importers: Set<string>; viaImport: boolean }>();
  for (const e of errors) {
    const r = rootOf(e);
    const g = byRoot.get(r.path) ?? { errors: [], importers: new Set<string>(), viaImport: false };
    g.errors.push(e);
    if (e.file) g.importers.add(e.file);
    g.viaImport ||= r.viaImport;
    byRoot.set(r.path, g);
  }
  // a shared root: an imported module that errors point at (missing or broken), or a shared file with errors in 2+ places
  const rootGroups: FixGroup[] = [];
  const rest: BuildError[] = [];
  for (const [path, g] of byRoot) {
    const shared = path !== "(no file)" && (g.viaImport || (isSharedPath(path) && (g.importers.size > 1 || g.errors.length > 1)));
    if (shared) rootGroups.push({ focus: [path], errors: g.errors, root: true });
    else rest.push(...g.errors);
  }
  rootGroups.sort((a, b) => b.errors.length - a.errors.length);
  // the rest by file, a few files per request (errors without a file go with the first group)
  const byFile = new Map<string, BuildError[]>();
  for (const e of rest) byFile.set(e.file ?? "(no file)", [...(byFile.get(e.file ?? "(no file)") ?? []), e]);
  const fileGroups: FixGroup[] = [];
  const keys = [...byFile.keys()].sort((a, b) => byFile.get(b)!.length - byFile.get(a)!.length);
  for (let i = 0; i < keys.length; i += perRequest) {
    const chunk = keys.slice(i, i + perRequest);
    fileGroups.push({ focus: chunk.filter((k) => k !== "(no file)"), errors: chunk.flatMap((k) => byFile.get(k)!), root: false });
  }
  return [...rootGroups, ...fileGroups].slice(0, maxRequests);
}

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

/** Added when patching did not help: the other strategy before the loop stops early. */
const REWRITE_RULE = `
ANOTHER WAY THIS TIME: the last repair round did not reduce the errors, so patching these files again will not work. REWRITE each file you change from scratch, cleanly and COMPLETE, from the product contract: keep its route, its default export, the exports other files import and the API paths it calls, but do not copy the broken code. Prefer simple, plainly typed code over clever code.
`;

export function fixerPrompt(input: FixerInput): string {
  const security = input.errors.some((e) => e.step === "security" || e.step === "secrets") ? SECURITY_RULES : "";
  const focus = input.focus?.length
    ? `\nFOCUS OF THIS REQUEST: fix these errors by changing ONLY these files (create a file that does not exist yet): ${input.focus.join(", ")}. Other errors of the project are repaired in separate requests, so do not touch other files unless one of the errors below cannot be fixed without it.${input.focus.length === 1 && input.errors.length > 1 ? " Several files fail because of this ONE file: fix it at the root (add the missing export, fix its types, or create it) instead of patching each file that uses it." : ""}\n`
    : "";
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
${security}${focus}${input.rewrite ? REWRITE_RULE : ""}${input.attempt >= 1 ? `\nEarlier repair attempts did not fully work, so the errors below are what REMAINS. Look carefully at imports, exact types and file paths before you answer.\n` : ""}${input.rejected?.length ? `\nYour previous answer contained files that were refused: ${input.rejected.map((r) => `${r.path} (${r.reason})`).join("; ")}. Do not repeat that.\n` : ""}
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

/** One focused Fixer request; a cut-off answer keeps only its complete files. */
async function askFixer(callAI: CallAI, input: FixerInput, log: Pick<Console, "log">): Promise<string> {
  const { text, truncated } = await askWithCutInfo(callAI, fixerPrompt(input), {
    // Round 3 and later: a stronger model, when AI_ROUTING defines one for "fixer-strong" (otherwise the same chain).
    agent: input.attempt >= 2 ? "fixer-strong" : "fixer",
    thinkingBudget: input.attempt >= 2 ? 4096 : 2048,
  });
  if (!truncated) return text;
  const cut = dropCutFile(text);
  log.log("FIXER ANSWER CUT", JSON.stringify({ round: input.attempt, focus: input.focus ?? [], dropped: cut.dropped }));
  return cut.text;
}

/**
 * Asks the Fixer and applies its answers. The round's errors are split into small requests (planFixes): shared root files first,
 * one after another (later requests see the repaired file), then the other groups at the same time. A file changed by an earlier
 * request of the same round is not overwritten by a later one. Throws only when the AI itself is unavailable.
 */
export async function requestFix(callAI: CallAI, parts0: Parts, input0: FixerInput, appName?: string, log: Pick<Console, "log"> = console): Promise<FixResult & { answerChars: number }> {
  // first the repairs that need no AI (lib/build/platform-props.ts): a prop a platform component does not have is left out
  const auto = autoRepair(parts0, input0, appName, log);
  if (auto && !auto.input.errors.length) return { parts: auto.parts, applied: auto.applied, rejected: [], answerChars: 0 };
  const parts = auto?.parts ?? parts0;
  const input = auto?.input ?? input0;
  const withAuto = (r: FixResult & { answerChars: number }) => (auto ? { ...r, parts: r.applied.length ? r.parts : parts, applied: [...new Set([...auto.applied, ...r.applied])] } : r);
  return withAuto(await requestFixAI(callAI, parts, input, appName, log));
}

/** The repairs done in code. null = nothing to do. */
function autoRepair(parts: Parts, input: FixerInput, appName: string | undefined, log: Pick<Console, "log">): { parts: Parts; input: FixerInput; applied: string[] } | null {
  let res: ReturnType<typeof stripUnknownPlatformProps>;
  try {
    res = stripUnknownPlatformProps(input.files, input.allErrors ?? input.errors, fixerProtectedPaths(appName, input.files));
  } catch (e) {
    log.log("AUTO FIX FAILED", (e as Error).message);
    return null;
  }
  if (!res.changed.size) return null;
  const r = applyFixes(parts, [...res.changed].map(([path, content]) => `=== FILE: ${path} ===\n${content}\n`).join("\n"), appName);
  if (!r.applied.length) return null;
  const settled = new Set([...res.settled].filter((e) => !!e.file && r.applied.includes(e.file)));
  log.log("AUTO FIX", JSON.stringify({ round: input.attempt, settled: settled.size, files: r.applied, props: res.fixes.slice(0, 12).map((f) => `${f.file}:${f.line} <${f.tag}> ${f.props.join(",")}`) }));
  const files = input.files.map((f) => (res.changed.has(f.path) && r.applied.includes(f.path) ? { path: f.path, content: res.changed.get(f.path)! } : f));
  const { allErrors: _all, ...rest } = input; // eslint-disable-line @typescript-eslint/no-unused-vars
  // the AI gets as many errors as before: the ones the code could not settle, refilled from the rest of the check
  const errors = (input.allErrors ?? input.errors).filter((e) => !settled.has(e)).slice(0, input.errors.length);
  return { parts: r.parts, input: { ...rest, files, errors }, applied: r.applied };
}

async function requestFixAI(callAI: CallAI, parts: Parts, input: FixerInput, appName?: string, log: Pick<Console, "log"> = console): Promise<FixResult & { answerChars: number }> {
  const groups = planFixes(input.files, input.errors);
  if (groups.length <= 1) {
    // one small request (or nothing to plan): the plain way
    const answer = await askFixer(callAI, { ...input, focus: groups[0]?.focus }, log);
    return { ...applyFixes(parts, answer, appName), answerChars: answer.length };
  }
  log.log("FIXER PLAN", JSON.stringify({ round: input.attempt, errors: input.errors.length, requests: groups.map((g) => ({ focus: g.focus, errors: g.errors.length, root: g.root })) }));

  let current = parts;
  let files = input.files;
  const applied: string[] = [];
  const rejected: { path: string; reason: string }[] = [];
  let answerChars = 0;
  const take = (answer: string) => {
    answerChars += answer.length;
    const clash = applied.filter((p) => new RegExp(`^=== FILE: ${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} ===`, "m").test(answer));
    const r = applyFixes(current, clash.length ? withoutFiles(answer, clash) : answer, appName);
    // not a refusal the AI must hear about next round: the file was simply repaired by another request of this round
    if (clash.length) log.log("FIXER SKIPPED", JSON.stringify({ round: input.attempt, files: clash, reason: "already changed by another repair in this round" }));
    rejected.push(...r.rejected);
    if (!r.applied.length) return;
    current = r.parts;
    applied.push(...r.applied.filter((p) => !applied.includes(p)));
    // later requests see the repaired files
    const now = new Map([...parseFiles(current.frontend, "app/page.tsx"), ...parseFiles(current.backend, "app/api/route.ts")].map((f) => [f.path, f.content] as const));
    if (r.applied.includes("prisma/schema.prisma")) now.set("prisma/schema.prisma", current.database);
    files = [...files.map((f) => (r.applied.includes(f.path) && now.has(f.path) ? { path: f.path, content: now.get(f.path)! } : f)), ...r.applied.filter((p) => !files.some((f) => f.path === p) && now.has(p)).map((p) => ({ path: p, content: now.get(p)! }))];
  };

  for (const g of groups.filter((x) => x.root)) take(await askFixer(callAI, { ...input, files, errors: g.errors, focus: g.focus }, log));
  const others = groups.filter((x) => !x.root);
  const answers = await Promise.all(others.map((g) => askFixer(callAI, { ...input, files, errors: g.errors, focus: g.focus }, log)));
  answers.forEach(take);
  return { parts: applied.length ? current : parts, applied, rejected, answerChars };
}
