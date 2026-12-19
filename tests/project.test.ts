import { describe, expect, it } from "vitest";
import { assembleProject, appNameFromSpec } from "@/lib/project";

const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n`;
const parts = (over: Record<string, string> = {}) => ({
  spec: "# Software Requirements Specification: Corner Bakery\n\nbody",
  qa: "QA",
  flow: "FLOW",
  frontend: file("app/page.tsx", "export default function P(){return <p>hi</p>}"),
  backend: file("app/api/items/route.ts", "export async function GET(){return Response.json([])}"),
  database: 'datasource db { provider = "postgresql" url = env("DATABASE_URL") }\ngenerator client { provider = "prisma-client-js" }\nmodel A { id String @id }',
  ...over,
});

describe("assembleProject", () => {
  it("names the app from the SRS title", () => {
    expect(appNameFromSpec("# Software Requirements Specification: Corner Bakery\n")).toBe("Corner Bakery");
    expect(appNameFromSpec("no heading")).toBe("My App");
  });

  it("contains scaffold, documents, generated code and the schema", () => {
    const { files, appName } = assembleProject(parts());
    const paths = files.map((f) => f.path);
    expect(appName).toBe("Corner Bakery");
    for (const p of ["package.json", "next.config.mjs", "middleware.ts", "SRS.md", "QA_REPORT.md", "PSEUDOCODE_AND_FLOWCHART.md", "app/page.tsx", "app/api/items/route.ts", "prisma/schema.prisma"]) {
      expect(paths).toContain(p);
    }
    expect(files.find((f) => f.path === "prisma/schema.prisma")!.content).toContain("model A");
  });

  it("has no duplicate paths", () => {
    const paths = assembleProject(parts()).files.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("never lets AI output replace scaffold-owned files (so it cannot switch type checking off again)", () => {
    const evil = file("next.config.mjs", "export default { typescript: { ignoreBuildErrors: true } }") + file("package.json", "{}") + file("middleware.ts", "export {}") + file("lib/db.ts", "export const db = 1");
    const r = assembleProject(parts({ frontend: evil + file("app/page.tsx", "export default function P(){return <p/>}") }));
    expect(r.rejected.sort()).toEqual(["lib/db.ts", "middleware.ts", "next.config.mjs", "package.json"]);
    expect(r.files.find((f) => f.path === "next.config.mjs")!.content).not.toContain("ignoreBuildErrors");
    expect(r.files.find((f) => f.path === "package.json")!.content).toContain('"next"');
  });

  it("still lets the AI restyle layout and global css", () => {
    const r = assembleProject(parts({ frontend: file("app/layout.tsx", "export default function L({children}:{children:React.ReactNode}){return <html><body>{children}</body></html>}") + file("app/globals.css", "body{color:red}") }));
    expect(r.rejected).toEqual([]);
    expect(r.files.find((f) => f.path === "app/globals.css")!.content).toBe("body{color:red}");
  });

  it("drops preview-only files, secrets files and path escapes", () => {
    const r = assembleProject(parts({ backend: file("__preview__/demo.json", "{}") + file(".env", "SECRET=1") + file("../../etc/passwd", "x") + file("app/api/ok/route.ts", "export async function GET(){}") }));
    const paths = r.files.map((f) => f.path);
    expect(paths).not.toContain("__preview__/demo.json");
    expect(paths).not.toContain(".env");
    expect(paths.some((p) => p.includes(".."))).toBe(false);
    expect(paths).toContain("app/api/ok/route.ts");
  });

  it("still accepts the code-injected libraries that are part of the generated backend (only LATER edits are refused)", () => {
    const r = assembleProject(parts({ backend: file("lib/session.ts", "export const requireAdmin = 1;") + file("lib/security.ts", "export const rateLimit = 1;") + file("app/api/ok/route.ts", "export async function GET(){}") }));
    expect(r.rejected).toEqual([]);
    expect(r.files.map((f) => f.path)).toEqual(expect.arrayContaining(["lib/session.ts", "lib/security.ts"]));
  });

  it("is deterministic", () => {
    expect(assembleProject(parts())).toEqual(assembleProject(parts()));
  });

  it("a missing flow document does not break the export", () => {
    expect(assembleProject(parts({ flow: undefined as unknown as string })).files.find((f) => f.path === "PSEUDOCODE_AND_FLOWCHART.md")!.content).toBe("");
  });
});
