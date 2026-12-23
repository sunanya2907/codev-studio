// Applies the files a Fixer agent returns to the project's parts (frontend / backend / database blobs, as stored in the history).
// The Fixer is an AI: it can return anything, so every file is checked before it is accepted.
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";
import { fixerProtectedPaths, safeProjectPath } from "@/lib/project";
import { wrapSearchParamsPage } from "@/lib/quality";

export type Parts = { frontend: string; backend: string; database: string };

export type FixResult = {
  parts: Parts;
  /** Files that were changed or added. */
  applied: string[];
  /** Files that were refused, with the reason (shown to the AI in the next round). */
  rejected: { path: string; reason: string }[];
};

const MAX_FILE_CHARS = 150_000;
const SCHEMA = "prisma/schema.prisma";

/** Where a brand-new file belongs: code that runs on the server goes to the backend part, the rest to the frontend part. */
const isBackendPath = (p: string) => /^(app\/api\/|lib\/|prisma\/|server\/)/.test(p);

export function applyFixes(parts: Parts, answer: string, appName = "My App"): FixResult {
  const front = new Map(parseFiles(parts.frontend, "app/page.tsx").map((f) => [f.path, f] as const));
  const back = new Map(parseFiles(parts.backend, "app/api/route.ts").map((f) => [f.path, f] as const));
  const owned = fixerProtectedPaths(appName, [...front.values(), ...back.values()]);
  let database = parts.database;
  const applied: string[] = [];
  const rejected: { path: string; reason: string }[] = [];

  // A fixer answer without any "=== FILE: path ===" marker would be read as ONE file named app/page.tsx: refuse that.
  const hasMarkers = /^=== FILE: .+ ===\s*$/m.test(answer);
  const incoming: GenFile[] = hasMarkers ? parseFiles(answer, "app/page.tsx") : [];
  if (!hasMarkers && answer.trim()) rejected.push({ path: "(answer)", reason: 'The answer had no "=== FILE: path ===" blocks.' });

  for (const f of incoming) {
    const path = safeProjectPath(f.path);
    if (!path) {
      rejected.push({ path: f.path, reason: "not a valid project path" });
      continue;
    }
    if (owned.has(path)) {
      rejected.push({ path, reason: "this file is owned by the platform and cannot be changed" });
      continue;
    }
    let content = f.content.replace(/^\s*```[a-zA-Z0-9_-]*\s*\n/, "").replace(/\n```\s*$/, ""); // models like to fence the file
    // a page with useSearchParams() goes inside <Suspense> (Next.js refuses to build it otherwise; lib/quality.ts)
    if (/(^|\/)app\/(.+\/)?page\.(tsx|jsx)$/.test(path)) content = wrapSearchParamsPage(content);
    if (!content.trim()) {
      rejected.push({ path, reason: "empty file" });
      continue;
    }
    if (content.length > MAX_FILE_CHARS) {
      rejected.push({ path, reason: "file too large" });
      continue;
    }
    if (/^=== FILE: /m.test(content)) {
      rejected.push({ path, reason: "contains a nested file marker" });
      continue;
    }
    if (path === SCHEMA) {
      if (!/\bmodel\s+\w+\s*\{/.test(content) || !/\bdatasource\s+\w+\s*\{/.test(content)) {
        rejected.push({ path, reason: "the schema must contain a datasource and models" });
        continue;
      }
      database = content;
    } else if (front.has(path)) front.set(path, { path, content });
    else if (back.has(path)) back.set(path, { path, content });
    else (isBackendPath(path) ? back : front).set(path, { path, content });
    applied.push(path);
  }

  if (!applied.length) return { parts, applied, rejected }; // nothing usable: hand back the original text untouched (no re-formatting churn)
  return {
    parts: { frontend: serializeFiles([...front.values()]), backend: serializeFiles([...back.values()]), database },
    applied: [...new Set(applied)],
    rejected,
  };
}
