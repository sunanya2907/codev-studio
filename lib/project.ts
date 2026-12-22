// The ONE place that turns a saved build (spec, frontend, backend, database ...) into the file set of the project.
//
// Before this file existed the browser did it twice (ZIP export and GitHub push) with small differences, and the server
// had no idea what the exported project really contained. Now the ZIP export, "Push to GitHub" and the build sandbox
// (lib/sandbox, Phase 1c) all call assembleProject(), so what is tested is exactly what the user downloads.
//
// Pure functions only: no database, no network, no "server-only", so it runs in the browser and in the worker.
import { cleanPath, parseFiles, type GenFile } from "@/lib/files";
import { scaffoldFiles } from "@/lib/scaffold";
import { seoFiles, siteDescription } from "@/lib/seo";
import { blockProtectedPaths } from "@/lib/blocks/catalog";
import { designProtectedPaths, THEME_PATH } from "@/lib/design/catalog";
import { appShellFiles, isReservedAppPath } from "@/lib/app-shell";
import { APP_TABBAR_PATH, isAppProject, withTabBar } from "@/lib/app-mode";

export type ProjectParts = {
  spec: string;
  qa: string;
  flow?: string | null;
  frontend: string;
  backend: string;
  database: string;
};

export type AssembledProject = {
  appName: string;
  files: GenFile[];
  /** AI-written files that were NOT used because they would replace a file owned by the scaffold (config, security, db). */
  rejected: string[];
};

/**
 * Scaffold files the AI is allowed to replace (branding / look). Every other scaffold file (package.json, tsconfig,
 * next.config, middleware, security helpers, lib/db, seed, deploy files ...) is owned by Build Core: the AI cannot
 * replace it, so it can never switch the type checker off again or weaken the security layer.
 */
export const AI_MAY_REPLACE_PATHS: ReadonlySet<string> = new Set<string>([
  "app/layout.tsx",
  "app/globals.css",
  THEME_PATH, // the build writes the theme chosen for its idea over the scaffold's default (lib/design)
  "public/icon.svg",
  "README.md",
]);

/**
 * Files that code (lib/quality.ts) writes into EVERY backend: the session and security libraries and the gateway client. They are
 * not part of the scaffold, but the AI and the Fixer must not rewrite them either: a "fix" that weakens requireAdmin() or rateLimit()
 * would silently remove the protections of the whole site.
 */
export const INJECTED_PROTECTED_PATHS: ReadonlySet<string> = new Set(["lib/session.ts", "lib/security.ts", "lib/gateway.ts"]);

/** Scaffold files that the AI (and the Fixer) may NOT replace: config, security, database access, seed, deploy files. */
export function scaffoldOwnedPaths(appName = "My App"): Set<string> {
  return new Set(scaffoldFiles(appName).map((f) => f.path).filter((p) => !AI_MAY_REPLACE_PATHS.has(p)));
}

/**
 * What the FIXER may not change: the scaffold-owned files plus the code-injected security libraries. (assembleProject itself must
 * accept the injected libraries, because they are part of the generated backend it assembles; only later edits are refused.)
 */
/**
 * The files the India pack (lib/india-pack.ts) writes into a website for India: money in paise, GST, UPI, invoices, the DPDP notice.
 * They are protected only where they are the pack's own (they carry its marker line): another site may have its own lib/upi.ts.
 * A copy of the pack's list, because this file also runs in the browser and the pack is server-only; tests/india-wiring.test.ts
 * keeps the two equal.
 */
export const INDIA_PACK_PATHS: readonly string[] = ["lib/india.ts", "lib/upi.ts", "lib/qr.ts", "components/UpiQr.tsx", "lib/invoice.ts", "app/privacy/dpdp.ts"];
export const INDIA_PACK_MARKER = "Written by Build_Core, not by the AI";
export function indiaPackPaths(files: readonly GenFile[]): string[] {
  return files.filter((f) => INDIA_PACK_PATHS.includes(f.path) && f.content.includes(INDIA_PACK_MARKER)).map((f) => f.path);
}

export function fixerProtectedPaths(appName = "My App", files: readonly GenFile[] = []): Set<string> {
  // ... and the integration blocks' files (lib/blocks: payments, webhooks, Google sign-in, uploads ...): a "fix" there could
  // mark unpaid orders as paid or open private files, so they are never handed to the Fixer. The same for the India pack's files.
  return new Set([...scaffoldOwnedPaths(appName), ...INJECTED_PROTECTED_PATHS, ...blockProtectedPaths(), ...designProtectedPaths(), ...indiaPackPaths(files), APP_TABBAR_PATH]);
}

/** Safe project path for a file the AI wrote, or null when it must never be part of the project (see projectPath). */
export function safeProjectPath(raw: string): string | null {
  return projectPath(raw);
}

export function appNameFromSpec(spec: string): string {
  return (spec.match(/^#\s+(?:Software Requirements Specification:?\s*)?(.+)$/m)?.[1] || "").trim() || "My App";
}

/** Safe path for a generated file, or null when it must not be part of the project (escape attempts, preview-only files). */
function projectPath(raw: string): string | null {
  const path = cleanPath(raw);
  if (!path) return null;
  if (path.startsWith("__preview__/")) return null; // demo database of the Live Preview only
  if (/(^|\/)\.env(\.|$)/.test(path)) return null; // a generated project never ships its own secrets file
  if (/(^|\/)\.git(\/|$)/.test(path)) return null;
  return path;
}

export function assembleProject(parts: ProjectParts, opts: { appName?: string } = {}): AssembledProject {
  const appName = opts.appName || appNameFromSpec(parts.spec);
  const description = siteDescription(parts.spec, appName);
  const scaffold = scaffoldFiles(appName, { description });
  const owned = scaffoldOwnedPaths(appName);

  const byPath = new Map<string, GenFile>();
  for (const f of scaffold) byPath.set(f.path, f);
  byPath.set("SRS.md", { path: "SRS.md", content: parts.spec });
  byPath.set("QA_REPORT.md", { path: "QA_REPORT.md", content: parts.qa });
  byPath.set("PSEUDOCODE_AND_FLOWCHART.md", { path: "PSEUDOCODE_AND_FLOWCHART.md", content: parts.flow ?? "" });

  const rejected: string[] = [];
  const addGenerated = (blob: string, defaultPath: string) => {
    for (const f of parseFiles(blob, defaultPath)) {
      const path = projectPath(f.path);
      if (!path) continue;
      if (owned.has(path) || isReservedAppPath(path)) {
        rejected.push(path);
        continue;
      }
      byPath.set(path, { path, content: f.content });
    }
  };
  addGenerated(parts.frontend, "app/page.tsx");
  addGenerated(parts.backend, "app/api/route.ts");

  // The database agent's schema is always the project's schema.
  byPath.set("prisma/schema.prisma", { path: "prisma/schema.prisma", content: parts.database });

  // Sitemap, robots and a title for every client page (lib/seo.ts): written by code, never replacing a file the AI wrote.
  for (const f of seoFiles([...byPath.values()])) byPath.set(f.path, f);

  // The app files that depend on this build (lib/app-shell.ts): name and colours for the manifest and icons, the offline page, and the
  // install prompt in a layout the AI wrote without it.
  for (const f of appShellFiles([...byPath.values()], appName, description)) byPath.set(f.path, f);
  // an App build (lib/app-mode.ts): its bottom tab bar on every screen, also when the AI wrote its own layout
  const layout = byPath.get("app/layout.tsx");
  if (layout && isAppProject([...byPath.values()])) byPath.set(layout.path, { path: layout.path, content: withTabBar(layout.content).content });

  return { appName, files: [...byPath.values()], rejected: [...new Set(rejected)] };
}
