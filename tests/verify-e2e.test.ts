// REAL end-to-end verification: the real sandbox runner (install, schema, type check, `next build`, opening every page) and the
// real verify-and-repair loop. Only the AI is scripted: it returns a known-good fix. Slow (about 1 minute per check) and needs
// network, so it is off by default:   SMOKE_BUILD=1 npx vitest run tests/verify-e2e.test.ts
// (No PostgreSQL here on purpose: the database steps are proven by the sandbox image job in CI, see sandbox/README.md.)
import { describe, expect, it } from "vitest";
import { parseFiles } from "@/lib/files";
import type { CallAI } from "@/lib/build/ai-call";
import { verifyAndRepair, type VerifyLoopDeps } from "@/lib/build/verify-loop";
import { scaffoldFiles } from "@/lib/scaffold";
import { createLocalSandbox } from "@/lib/sandbox/local";
import { sampleProject, type Variant } from "../scripts/sample-project";
import { FAKE } from "./fixtures/fake-secrets";

const enabled = process.env.SMOKE_BUILD === "1";
const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;
const quiet = { log: () => {}, error: () => {} };
const sandbox = createLocalSandbox({ env: { ...process.env, RUNNER_NO_POSTGRES: "1", RUNNER_NPM_CACHE: process.env.RUNNER_NPM_CACHE ?? "/tmp/bc-e2e-npm-cache" }, timeoutMs: 280_000 });

/** The sample project of a variant, split into the parts the history stores (everything that is not scaffold). */
function partsOf(variant: Variant) {
  const files = sampleProject(variant).files;
  const scaffold = new Set(scaffoldFiles("Corner Shop").map((f) => f.path));
  const generated = files.filter((f) => !scaffold.has(f.path) && !/^(SRS|QA_REPORT|PSEUDOCODE_AND_FLOWCHART)\.md$/.test(f.path) && f.path !== "prisma/schema.prisma");
  const dbFree = variant === "nodb" || variant === "secure" || variant.startsWith("sec-") || variant.startsWith("build-");
  const apiNoDb = `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\nexport async function GET() { return NextResponse.json([{ id: "1", title: "Tea", price: 120 }]); }`;
  const backendFile = (p: string) => /^(app\/api\/|lib\/)/.test(p);
  const blob = (list: typeof generated) => list.map((f) => file(f.path, !dbFree && f.path === "app/api/items/route.ts" ? apiNoDb : f.content)).join("");
  return {
    frontend: blob(generated.filter((f) => !backendFile(f.path))),
    backend: blob(generated.filter((f) => backendFile(f.path))),
    database: files.find((f) => f.path === "prisma/schema.prisma")!.content,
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

  it("a page with useSearchParams() but no <Suspense> (which `next build` refuses) is wrapped by the platform and passes the first real build, without the AI", async () => {
    // The sample project goes through applyQualityFrontend like every build, and lib/quality.ts (wrapSearchParamsPage) wraps the
    // page there. Before that wrap, this exact page failed `next build` and needed a repair round.
    const r = run("build-suspense", () => {
      throw new Error("the AI must not be called");
    });
    const o = await r.promise;
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(o.rounds).toHaveLength(1);
    expect(r.prompts).toHaveLength(0);
    const page = parseFiles(o.parts.frontend, "x").find((f) => f.path === "app/page.tsx")!.content;
    expect(page).toContain("export default function HomeWithSuspense()");
    expect(page).toContain("<Suspense fallback={null}>");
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

  // ---- Phase 2a: real attacks, real repairs ----
  it("SECURITY: an admin API that trusts any cookie is attacked with a forged cookie, repaired with requireAdmin, and the re-check passes", async () => {
    const fixed = file("app/api/admin/users/route.ts", `import { NextResponse } from "next/server";\nimport { requireAdmin, unauthorized } from "@/lib/session";\nexport const dynamic = "force-dynamic";\nexport async function GET(req: Request) { const admin = await requireAdmin(req); if (!admin) return unauthorized(); return NextResponse.json([{ id: admin.id }]); }`);
    const r = run("sec-admin-open", fixed);
    const o = await r.promise;
    expect(r.prompts[0]).toContain("[security admin-access] [critical] Admin API routes need a real admin session. GET with forged session cookie answered 200");
    expect(r.prompts[0]).toContain("SECURITY FINDINGS");
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(o.rounds.map((x) => x.ok)).toEqual([false, true]);
    expect(o.security).toMatchObject({ blocked: false, probes: { failed: 0 } });
  }, 290_000);

  it("SECURITY: a login without rate limiting is attacked with 14 wrong passwords, repaired with rateLimit, and the re-check passes", async () => {
    const fixed = file("app/api/auth/login/route.ts", `import { NextResponse } from "next/server";\nimport { clientIp, rateLimit, tooMany } from "@/lib/security";\nexport const dynamic = "force-dynamic";\nexport async function POST(req: Request) { const rl = rateLimit("login:" + clientIp(req), 5, 60_000); if (!rl.ok) return tooMany(rl.retryAfter); return NextResponse.json({ error: "Wrong email or password." }, { status: 401 }); }`);
    const r = run("sec-login", fixed);
    const o = await r.promise;
    expect(r.prompts[0]).toContain("never answered 429");
    expect(o).toMatchObject({ status: "passed", ok: true });
  }, 290_000);

  it("SECURITY: a live payment key written into the code is caught BEFORE the sandbox runs, and replaced by an environment variable", async () => {
    const fixed = file("app/page.tsx", `const STRIPE = process.env.STRIPE_SECRET_KEY ?? "";\nexport default function Home() { return <main className="p-6"><h1>Shop</h1><p>{STRIPE.length}</p></main>; }`);
    const r = run("sec-secret", fixed);
    const o = await r.promise;
    expect(o.rounds[0].steps.map((x) => x.name)).toEqual(["secrets"]); // the sandbox was not even started in round 0
    expect(r.prompts[0]).toMatch(/Hardcoded a live Stripe key \(sk_l\.\.\.\)/);
    expect(JSON.stringify(o.rounds)).not.toContain(FAKE.stripeLive().slice(0, 14));
    expect(o).toMatchObject({ status: "passed", ok: true });
  }, 290_000);

  it("SECURITY: a correctly secured site survives every attack in a real sandbox run (the platform's middleware, rate limit, session and redirect helpers working together)", async () => {
    const r = run("secure", () => {
      throw new Error("the AI must not be called");
    });
    const o = await r.promise;
    expect(o).toMatchObject({ status: "passed", ok: true });
    expect(o.rounds).toHaveLength(1);
    const probes = o.report!.security!.probes;
    expect(probes.filter((p) => p.status === "fail")).toEqual([]);
    for (const id of ["csrf", "admin-access", "login-bruteforce", "login-bypass", "open-redirect", "xss-reflected", "exposed-files", "body-limit", "secret-leak", "headers"]) {
      expect(probes.filter((p) => p.id === id).every((p) => p.status === "pass"), id).toBe(true);
    }
    expect(o.security).toMatchObject({ blocked: false });
    expect(o.security!.audit!.accepted).toBeGreaterThanOrEqual(3);
  }, 290_000);
});
