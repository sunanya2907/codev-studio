// REAL end-to-end verification: the real sandbox runner (install, schema, type check, `next build`, opening every page) and the
// real verify-and-repair loop. Only the AI is scripted: it returns a known-good fix. Slow (about 1 minute per check) and needs
// network, so it is off by default:   SMOKE_BUILD=1 npx vitest run tests/verify-e2e.test.ts
// (No PostgreSQL here on purpose: the database steps are proven by the sandbox image job in CI, see sandbox/README.md.)
import { describe, expect, it } from "vitest";
import { parseFiles } from "@/lib/files";
import type { CallAI } from "@/lib/build/ai-call";
import { verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import { createLocalSandbox } from "@/lib/sandbox/local";
import { sampleProject, type Variant } from "../scripts/sample-project";

const enabled = process.env.SMOKE_BUILD === "1";
const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;
const quiet = { log: () => {}, error: () => {} };
const sandbox = createLocalSandbox({ env: { ...process.env, RUNNER_NO_POSTGRES: "1", RUNNER_NPM_CACHE: process.env.RUNNER_NPM_CACHE ?? "/tmp/bc-e2e-npm-cache" }, timeoutMs: 280_000 });

/** The sample project of a variant, split into the parts the history stores. The API route does not need a database. */
function partsOf(variant: Variant) {
  const files = sampleProject(variant).files;
  const content = (p: string) => files.find((f) => f.path === p)!.content;
  const apiNoDb = `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\nexport async function GET() { return NextResponse.json([{ id: "1", title: "Tea", price: 120 }]); }`;
  const generated = files.filter((f) => /^(app\/(page|login\/page|shop\/page)\.tsx|components\/AuthShell\.tsx)$/.test(f.path));
  return {
    frontend: generated.map((f) => file(f.path, f.content)).join(""),
    backend: file("app/api/items/route.ts", apiNoDb) + files.filter((f) => /^lib\/(session|security|upload)\.ts$|^app\/api\/upload\//.test(f.path) || (f.path.startsWith("lib/") && !["lib/db.ts"].includes(f.path) && !/^lib\/(cart|preview)/.test(f.path))).map((f) => file(f.path, f.content)).join(""),
    database: content("prisma/schema.prisma"),
  };
}

function run(variant: Variant, fixAnswer: string | ((prompt: string) => string), maxRepairs = 2) {
  const prompts: string[] = [];
  const events: Record<string, unknown>[] = [];
  const callAI: CallAI = async (prompt) => {
    prompts.push(prompt);
    return typeof fixAnswer === "string" ? fixAnswer : fixAnswer(prompt);
  };
  const deps: VerifyLoopDeps = { sandbox, callAI, emit: (e) => events.push(e), deadline: Date.now() + 25 * 60_000, maxRepairs, log: quiet, sleep: async () => {} };
  return { prompts, events, promise: verifyAndRepair({ spec: "# Software Requirements Specification: Corner Shop\n## 5. Data Model\n- Item\n## 6. API\n- GET /api/items\n## 7. Pages\n- /", parts: partsOf(variant) }, deps) };
}

describe.skipIf(!enabled)("verify and repair with the real compiler", () => {
  it("a project that is fine passes the first check and the AI is never asked", async () => {
    const r = run("nodb", () => {
      throw new Error("the AI must not be called");
    });
    const o = await r.promise;
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(o.rounds).toHaveLength(1);
    expect(r.prompts).toHaveLength(0);
  }, 290_000);

  it("a TYPE ERROR is found by the real type checker, repaired from the real message, and re-checked for real", async () => {
    const r = run("type-error", file("app/page.tsx", `export default function Home() { const count: number = 3; return <main className="p-6"><h1>Items: {count}</h1></main>; }`));
    const o = await r.promise;
    expect(r.prompts[0]).toContain("[typecheck TS2322] Type 'string' is not assignable to type 'number'");
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(o.rounds.map((x) => x.ok)).toEqual([false, true]);
    expect(parseFiles(o.parts.frontend, "x").find((f) => f.path === "app/page.tsx")!.content).toContain("const count: number = 3");
  }, 290_000);

  it("a failure that ONLY `next build` sees (useSearchParams without Suspense) is repaired", async () => {
    const fixed = `"use client";\nimport { Suspense } from "react";\nimport { useSearchParams } from "next/navigation";\nfunction Q() { const q = useSearchParams().get("q"); return <p>{q}</p>; }\nexport default function Home() { return <main className="p-6"><Suspense fallback={null}><Q /></Suspense></main>; }`;
    const r = run("build-suspense", file("app/page.tsx", fixed));
    const o = await r.promise;
    expect(r.prompts[0]).toMatch(/\[build\] useSearchParams\(\) should be wrapped in a suspense boundary/);
    expect(o).toMatchObject({ status: "passed", ok: true });
  }, 290_000);

  it("a page that CRASHES AT RUNTIME (builds fine, returns 500) is found by opening it, and repaired", async () => {
    const fixed = `export const dynamic = "force-dynamic";\nexport default function Shop() { const items: string[] = []; return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>; }`;
    const r = run("runtime-crash", file("app/shop/page.tsx", fixed));
    const o = await r.promise;
    expect(r.prompts[0]).toContain("Opening /shop fails: 500");
    expect(r.prompts[0]).toContain("Cannot read properties of undefined (reading 'map')");
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(o.rounds[0].steps.find((s) => s.name === "build")!.status).toBe("ok"); // the build passed: only RUNNING it showed the bug
  }, 290_000);

  it("a Fixer that does not fix it ends as a FAILURE, never as a pass", async () => {
    const r = run("type-error", file("app/page.tsx", `export default function Home() { const count: number = "still wrong"; return <p>{count}</p>; }`), 1);
    const o = await r.promise;
    expect(o).toMatchObject({ status: "unfixed", ok: false });
    expect(o.rounds.map((x) => x.ok)).toEqual([false, false]);
    expect(o.errors[0]).toMatchObject({ file: "app/page.tsx", code: "TS2322" });
  }, 290_000);
});
