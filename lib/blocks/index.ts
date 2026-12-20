// Integration blocks: the catalogue (lib/blocks/catalog.ts) plus the code that writes a block's files into a generated project.
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { integrationsGuide, type Block } from "@/lib/blocks/catalog";

export * from "@/lib/blocks/catalog";

const source = (b: Block, path: string): string => {
  const s = BLOCK_SOURCES[b.id]?.[path];
  if (s === undefined) throw new Error(`Block ${b.id} has no file ${path} (run node scripts/sync-blocks.mjs)`);
  return s.trim(); // like every file of a generated project (lib/files.ts parseFiles trims), so applying twice changes nothing
};

/**
 * Writes the selected blocks' files into one part of the project (a "=== FILE:" blob). Block files always replace an AI-written file
 * with the same path, except the replaceable ones (the AI's version is kept). Safe to run more than once.
 */
export function applyBlockFiles(blob: string, side: "frontend" | "backend", blocks: readonly Block[]): string {
  if (!blocks.length) return blob;
  const defaultPath = side === "frontend" ? "app/page.tsx" : "app/api/route.ts";
  const files: GenFile[] = blob.trim() ? parseFiles(blob, defaultPath) : [];
  if (!files.length && blob.trim()) return blob;
  const index = new Map(files.map((f, i) => [f.path, i]));
  const put = (path: string, content: string, keepExisting: boolean) => {
    const i = index.get(path);
    if (i === undefined) {
      index.set(path, files.length);
      files.push({ path, content });
    } else if (!keepExisting) files[i] = { path, content };
  };
  for (const b of blocks) for (const p of b[side]) put(p, source(b, p), b.replaceable.includes(p));
  if (side === "backend") put("INTEGRATIONS.md", integrationsGuide(blocks), false);
  return serializeFiles(files);
}
