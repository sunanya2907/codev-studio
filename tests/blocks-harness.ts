// Writes the integration blocks of generated websites into a scratch project, together with the files Build_Core injects into every
// generated backend (lib/session.ts, lib/security.ts, lib/gateway.ts: the REAL ones from lib/quality.ts) and an in-memory database,
// so tests can import and run the blocks' real route handlers. "@/..." imports become relative paths; packages (next, zod, jose ...)
// resolve through a link to the studio's node_modules.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { applyQualityBackend } from "@/lib/quality";
import { parseFiles } from "@/lib/files";
import { siteImagesSource, THEMES } from "@/lib/design";

const STUDIO = path.resolve(__dirname, "..");

export type Harness = { dir: string; file: (p: string) => string; import: <T = any>(p: string) => Promise<T>; cleanup: () => void };

const FAKE_DB = `// in-memory database of the test (tests/fake-prisma.ts), set by the test before the first import
export const db: any = new Proxy({}, { get: (_t, k) => (globalThis as any).__fakeDb[k] });
`;

function relImports(file: string, content: string): string {
  return content.replace(/(from\s+|import\s*\(\s*)(["'])@\/([^"']+)\2/g, (_m, pre: string, q: string, target: string) => {
    let rel = path.relative(path.dirname(file), target).split(path.sep).join("/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    return `${pre}${q}${rel}${q}`;
  });
}

export function createHarness(): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-blocks-"));
  fs.symlinkSync(path.join(STUDIO, "node_modules"), path.join(dir, "node_modules"), "junction");
  const files = new Map<string, string>();
  for (const block of Object.values(BLOCK_SOURCES)) for (const [p, c] of Object.entries(block)) files.set(p, c);
  for (const f of parseFiles(applyQualityBackend("=== FILE: app/api/ping/route.ts ===\nexport const GET = () => new Response('ok');\n"), "app/api/route.ts")) {
    if (f.path.startsWith("lib/")) files.set(f.path, f.content);
  }
  files.set("lib/db.ts", FAKE_DB);
  // the design system's pictures file is generated per build (lib/design): one stock photo, the rest generated
  files.set(
    "lib/site-images.ts",
    siteImagesSource(THEMES.saffron, { hero: { src: "https://images.pexels.com/photos/1/pexels-photo-1.jpeg", alt: "Sweets on a plate", credit: { name: "Asha", url: "https://www.pexels.com/@asha", source: "Pexels", sourceUrl: "https://www.pexels.com/photo/1/" } } }),
  );
  for (const [p, c] of files) {
    const target = path.join(dir, p);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, relImports(p, c));
  }
  return {
    dir,
    file: (p) => path.join(dir, p),
    import: (p) => import(/* @vite-ignore */ path.join(dir, p)),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
