import { describe, expect, it } from "vitest";
import { parseFiles } from "@/lib/files";
import { applyFixes, type Parts } from "@/lib/build/fixes";
import { fixerPrompt, selectContext } from "@/lib/build/fixer";
import type { BuildError } from "@/lib/build/verify-types";
import { sampleProject } from "../scripts/sample-project";
import { shopProject } from "../scripts/shop-project";

const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;
const parts = (): Parts => ({
  frontend: file("app/page.tsx", "export default function Home() { return <p>old</p>; }") + file("app/login/page.tsx", "export default function L() { return <p>login</p>; }"),
  backend: file("app/api/items/route.ts", "export async function GET() { return Response.json([]); }") + file("lib/helpers.ts", "export const a = 1;"),
  database: 'generator client { provider = "prisma-client-js" }\ndatasource db { provider = "postgresql" url = env("DATABASE_URL") }\nmodel User { id String @id }',
});
const contentOf = (blob: string, path: string) => parseFiles(blob, "x").find((f) => f.path === path)?.content;

describe("applyFixes", () => {
  it("replaces a changed file where it lives and leaves the others alone", () => {
    const r = applyFixes(parts(), file("app/page.tsx", "export default function Home() { return <p>fixed</p>; }") + file("lib/helpers.ts", "export const a = 2;"));
    expect(r.applied.sort()).toEqual(["app/page.tsx", "lib/helpers.ts"]);
    expect(contentOf(r.parts.frontend, "app/page.tsx")).toContain("fixed");
    expect(contentOf(r.parts.backend, "lib/helpers.ts")).toContain("a = 2");
    expect(contentOf(r.parts.frontend, "app/login/page.tsx")).toContain("login"); // untouched
    expect(contentOf(r.parts.backend, "app/api/items/route.ts")).toContain("GET");
    expect(r.rejected).toEqual([]);
  });

  it("puts new files where they belong: server code in the backend, the rest in the frontend", () => {
    const r = applyFixes(parts(), file("components/Banner.tsx", "export default function Banner() { return <b/>; }") + file("lib/format.ts", "export const f = 1;") + file("app/api/new/route.ts", "export async function GET() { return Response.json(1); }"));
    expect(contentOf(r.parts.frontend, "components/Banner.tsx")).toBeTruthy();
    expect(contentOf(r.parts.backend, "lib/format.ts")).toBeTruthy();
    expect(contentOf(r.parts.backend, "app/api/new/route.ts")).toBeTruthy();
  });

  it("replaces the schema through the database part", () => {
    const schema = 'generator client { provider = "prisma-client-js" }\ndatasource db { provider = "postgresql" url = env("DATABASE_URL") }\nmodel User { id String @id\n email String }';
    const r = applyFixes(parts(), file("prisma/schema.prisma", schema));
    expect(r.parts.database).toBe(schema);
    expect(r.applied).toEqual(["prisma/schema.prisma"]);
  });

  it("refuses scaffold-owned files, bad paths, empty files and a schema without models", () => {
    const r = applyFixes(
      parts(),
      file("next.config.mjs", "export default { typescript: { ignoreBuildErrors: true } }") + file("package.json", "{}") + file("../escape.ts", "x") + file(".env", "A=1") + file("app/empty.tsx", "   ") + file("prisma/schema.prisma", "nothing useful")
    );
    expect(r.applied).toEqual([]);
    // (invalid paths and empty files are already dropped when the answer is parsed; the others are refused with a reason)
    expect(r.rejected.map((x) => x.path).sort()).toEqual([".env", "next.config.mjs", "package.json", "prisma/schema.prisma"]);
    expect(r.parts).toEqual(parts()); // nothing changed, not even formatting
  });

  it("refuses the code-injected security libraries too (a 'fix' must never weaken requireAdmin or rateLimit)", () => {
    const r = applyFixes(parts(), file("lib/session.ts", "export const requireAdmin = async () => ({ id: 'anyone' });") + file("lib/security.ts", "export const rateLimit = () => ({ ok: true, retryAfter: 0 });") + file("lib/gateway.ts", "export {}"));
    expect(r.applied).toEqual([]);
    expect(r.rejected.map((x) => x.path).sort()).toEqual(["lib/gateway.ts", "lib/security.ts", "lib/session.ts"]);
  });

  it("an answer without file markers is not read as a file", () => {
    const r = applyFixes(parts(), "Sure! I changed the import to a relative path.");
    expect(r.applied).toEqual([]);
    expect(r.rejected[0]).toMatchObject({ path: "(answer)" });
    expect(r.parts).toEqual(parts());
  });

  it("removes a markdown fence the model wrapped around a file", () => {
    const r = applyFixes(parts(), "=== FILE: app/page.tsx ===\n```tsx\nexport default function Home() { return <p>fenced</p>; }\n```\n");
    expect(contentOf(r.parts.frontend, "app/page.tsx")).toBe("export default function Home() { return <p>fenced</p>; }");
  });

  it("refuses huge files", () => {
    const r = applyFixes(parts(), file("app/page.tsx", "x".repeat(160_000)));
    expect(r.applied).toEqual([]);
    expect(r.rejected[0].reason).toMatch(/too large/);
  });
});

describe("what the Fixer is shown", () => {
  const files = sampleProject("good").files;
  const err = (over: Partial<BuildError>): BuildError => ({ step: "typecheck", message: "x", fixable: true, ...over });

  it("the files named by the errors, plus the schema", () => {
    const ctx = selectContext(files, [err({ file: "app/page.tsx", line: 1 })]);
    expect(ctx.map((f) => f.path).sort()).toEqual(["app/page.tsx", "prisma/schema.prisma"]);
  });

  it("a browser finding also shows the page's components and layout: the flaw is often there (a stuck badge lives in the Navbar)", () => {
    const shop = shopProject("shop-badge-stuck").files;
    const pathsFor = (over: Partial<BuildError>, budget?: number) => selectContext(shop, [err({ file: "app/products/page.tsx", ...over })], budget).map((f) => f.path);
    const named = ["app/products/page.tsx", "prisma/schema.prisma"];
    const shown = pathsFor({ step: "browser" });
    expect(shown.slice(0, 2)).toEqual(named);
    expect(shown).toEqual(expect.arrayContaining(["components/Navbar.tsx", "components/ProductCard.tsx", "components/AddToCart.tsx", "lib/cart.ts"])); // AddToCart: imported by the card
    expect(pathsFor({ step: "typecheck" })).toEqual(named); // a compile error names its own file
    const size = (p: string) => shop.find((f) => f.path === p)!.content.length;
    expect(pathsFor({ step: "browser" }, size(named[0]) + size(named[1]))).toEqual(named); // imports never push out a named file
  });

  it("a Navbar that only the layout uses is shown too, also through a relative import", () => {
    const at = (path: string, content: string) => ({ path, content });
    const project = [at("app/layout.tsx", 'import Navbar from "@/components/Navbar";'), at("app/(shop)/layout.tsx", 'import Side from "../../components/Side";'), at("app/(shop)/cart/page.tsx", 'import { x } from "@/nowhere";'), at("components/Navbar.tsx", ""), at("components/Side.tsx", ""), at("components/Other.tsx", "")];
    expect(selectContext(project, [err({ step: "browser", file: "app/(shop)/cart/page.tsx" })]).map((f) => f.path)).toEqual(["app/(shop)/cart/page.tsx", "app/layout.tsx", "app/(shop)/layout.tsx", "components/Navbar.tsx", "components/Side.tsx"]);
  });

  it("never cuts a file: a file that does not fit the budget is left out", () => {
    const ctx = selectContext(files, [err({ file: "app/page.tsx" })], 50);
    expect(ctx).toEqual([]);
  });

  it("the prompt carries the real errors, the rules, the protected files, the project's file list and the contract", () => {
    const p = fixerPrompt({ spec: "## 5. Data Model\n- Item\n## 6. API\n- GET /api/items\n## 7. Pages\n- /", errors: [err({ file: "app/page.tsx", line: 1, column: 40, code: "TS2322", message: "Type 'string' is not assignable to type 'number'." })], files, attempt: 0 });
    expect(p).toContain("1. app/page.tsx:1:40 [typecheck TS2322] Type 'string' is not assignable to type 'number'.");
    expect(p).toContain("=== FILE: app/page.tsx ===");
    expect(p).toContain("next.config.mjs"); // listed as platform-owned
    expect(p).toContain("model User"); // the seed's requirement
    expect(p).toContain("Prisma 5");
    expect(p).toMatch(/ALL FILES OF THE PROJECT[\s\S]*app\/login\/page\.tsx/);
    expect(p).toContain("GET /api/items");
    expect(p).not.toContain("Earlier repair attempts");
    expect(p).not.toContain("ignoreBuildErrors: true"); // the real config content is not echoed as an example
  });

  it("later attempts say so, and name files that were refused before", () => {
    const p = fixerPrompt({ spec: "x", errors: [err({ file: "app/page.tsx" })], files, attempt: 2, rejected: [{ path: "next.config.mjs", reason: "owned by the platform" }] });
    expect(p).toContain("Earlier repair attempts did not fully work");
    expect(p).toContain("next.config.mjs (owned by the platform)");
  });
});
