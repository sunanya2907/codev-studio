// Phase 4b: the project's documents, built by code from its files and its build check (lib/docs): SRS, diagrams, test report,
// security report. They must say only what is true: pages and endpoints the code has, checks that ran, and what was not tested.
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const { mocks } = vi.hoisted(() => ({ mocks: { auth: vi.fn(), user: vi.fn(), row: vi.fn() } }));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: mocks.user }, generationHistory: { findFirst: mocks.row } } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), redirect: vi.fn() }));

import { inventory, parseSchema, routeOf } from "@/lib/docs/inventory";
import { proofFor, routeMatches, splitRoute } from "@/lib/docs/md";
import { DOC_FILES, documentsOfBuild, parseVerification, projectDocs } from "@/lib/docs";
import { withDocuments } from "@/lib/docs/merge";
import { dataModel, siteMap } from "@/lib/docs/diagrams";
import { evidenceOf } from "@/lib/build/evidence";
import { makeCallAI } from "@/lib/build/ai-call";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { verifyAndRepair } from "@/lib/build/verify-loop";
import { assembleProject } from "@/lib/project";
import { secureScaffoldFiles } from "@/lib/secure-scaffold";
import type { GenFile } from "@/lib/files";
import { scriptedAI } from "./fixtures/scripted-ai";

const f = (path: string, content: string): GenFile => ({ path, content });

describe("what the code contains (inventory)", () => {
  it("routes from file paths: groups and private folders are not part of the address", () => {
    expect(routeOf("app/page.tsx", "page")).toBe("/");
    expect(routeOf("app/(shop)/products/[id]/page.tsx", "page")).toBe("/products/[id]");
    expect(routeOf("app/api/orders/[id]/route.ts", "route")).toBe("/api/orders/[id]");
    expect(routeOf("app/_components/page.tsx", "page")).toBe("/");
    expect(routeOf("components/page.tsx", "page")).toBeNull();
  });

  it("every exported method of an endpoint, with who may call it, read from its own code", () => {
    const inv = inventory([
      f("app/api/orders/route.ts", `export async function GET(req: Request) { const u = await getCurrentUser(req); }\nexport async function POST(req: Request) { const lim = rateLimit("o", 5, 60000); const u = await getCurrentUser(req); }`),
      f("app/api/admin/products/route.ts", "export async function POST(req: Request) { const a = await requireAdmin(req); }"),
      f("app/api/products/route.ts", "export async function GET() { return Response.json([]); }"),
      f("app/api/webhooks/stripe/route.ts", "export async function POST(req: Request) {}"),
      ...secureScaffoldFiles(),
    ]);
    const by = (m: string, r: string) => inv.apis.find((a) => a.method === m && a.route === r)!;
    expect(by("GET", "/api/orders")).toMatchObject({ access: "signed-in", rateLimited: false, checksOrigin: false });
    expect(by("POST", "/api/orders")).toMatchObject({ access: "signed-in", rateLimited: true, checksOrigin: true }); // the middleware's same-site rule
    expect(by("POST", "/api/admin/products").access).toBe("admin");
    expect(by("GET", "/api/products").access).toBe("public");
    expect(by("POST", "/api/webhooks/stripe").checksOrigin).toBe(false); // webhooks are exempt (signed by their sender)
  });

  it("pages: the middleware's private pages and admin area count, as does a sign-in redirect in the page", () => {
    const inv = inventory([
      f("app/page.tsx", "export default function Home() { return <h1>Welcome</h1>; }"),
      f("app/dashboard/page.tsx", "export default function D() { return null; }"),
      f("app/admin/orders/page.tsx", "export default function A() { return null; }"),
      f("app/admin/login/page.tsx", "export default function L() { return null; }"),
      f("app/orders/page.tsx", 'export default function O() { useEffect(() => { router.replace("/login"); }); return null; }'),
      ...secureScaffoldFiles(),
    ]);
    const acc = Object.fromEntries(inv.pages.map((p) => [p.route, p.access]));
    expect(acc).toEqual({ "/": "public", "/dashboard": "signed-in", "/admin/orders": "admin", "/admin/login": "public", "/orders": "signed-in" });
    expect(inv.middleware).toMatchObject({ present: true, adminGate: true, crossSiteGuard: true, sizeLimit: true, privatePages: ["/dashboard", "/profile", "/settings"] });
    expect(inv.middleware.headers).toEqual(expect.arrayContaining(["Content-Security-Policy", "X-Frame-Options", "Strict-Transport-Security"]));
    expect(inv.pages.find((p) => p.route === "/")!.title).toBe("Welcome");
  });

  it("tables, foreign keys, relations and fixed lists from the schema", () => {
    const { models, enums } = parseSchema(`enum Role {\n  USER\n  ADMIN\n}\nmodel User {\n  id String @id\n  email String @unique\n  role Role @default(USER)\n  orders Order[]\n}\nmodel Order {\n  id String @id\n  userId String\n  user User @relation(fields: [userId], references: [id])\n  note String?\n}`);
    expect(enums).toEqual([{ name: "Role", values: ["USER", "ADMIN"] }]);
    const order = models.find((m) => m.name === "Order")!;
    expect(order.fields.find((x) => x.name === "userId")).toMatchObject({ foreignKey: true });
    expect(order.fields.find((x) => x.name === "note")).toMatchObject({ optional: true });
    expect(models.find((m) => m.name === "User")!.fields.find((x) => x.name === "orders")).toMatchObject({ list: true, relation: "Order" });
    expect(dataModel({ pages: [], apis: [], models, enums, roles: [], middleware: {} as never })).toContain('User ||--o{ Order : "user"');
  });
});

describe("which check proves which route", () => {
  it("dynamic and catch-all segments, query strings, methods written before the address", () => {
    expect(routeMatches("/api/orders/[id]", "/api/orders/ck1")).toBe(true);
    expect(routeMatches("/api/orders/[id]", "/api/orders/ck1/items")).toBe(false);
    expect(routeMatches("/docs/[...slug]", "/docs/a/b")).toBe(true);
    expect(routeMatches("/a.b", "/axb")).toBe(false);
    expect(splitRoute("GET /api/admin/users")).toEqual({ method: "GET", path: "/api/admin/users" });
    const checks = [
      { id: "list", title: "", severity: "high" as const, status: "pass" as const, route: "GET /api/orders" },
      { id: "steal", title: "", severity: "critical" as const, status: "fail" as const, route: "/api/orders/[id]" },
      { id: "x", title: "", severity: "low" as const, status: "skip" as const, route: "/api/orders" },
    ];
    expect(proofFor("/api/orders", checks, "GET").status).toBe("passed");
    expect(proofFor("/api/orders", checks, "POST").status).toBe("not tested"); // a GET check proves nothing about POST
    expect(proofFor("/api/orders/[id]", checks, "GET").status).toBe("failed");
  });
});

// a real recorded sandbox run (22 journeys, 17 logged-in attacks) checked through the real verify loop
async function verifiedShop(reportName = "journeys-shop") {
  const ai = scriptedAI();
  const generate = async (p: string, o: unknown) => ({ text: (await ai.callAI(p, o as never)) || "ok", provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: false });
  const { callAI } = makeCallAI({ generate: generate as never, deadline: Date.now() + 600_000, userId: "u", purpose: "build" });
  const r = await runBuildPipeline({ buildId: "b1", prompt: "A corner shop", tier: "PRO", deadline: Date.now() + 600_000 }, { callAI, emit: () => {}, log: { log() {}, error() {} }, sleep: async () => {} });
  const report = JSON.parse(fs.readFileSync(`tests/fixtures/runner-reports/${reportName}.json`, "utf8"));
  const o = await verifyAndRepair({ spec: r.spec, parts: { frontend: r.frontend, backend: r.backend, database: r.database } }, { sandbox: { name: "fake", requiresDatabase: true, verify: async () => report }, callAI, emit: () => {}, deadline: Date.now() + 600_000, sleep: async () => {} });
  const v = { status: "passed", outcome: o.status, repairs: o.rounds.length - 1, degraded: o.degraded, message: o.message, checkedAt: "2026-12-21T10:00:00.000Z", security: o.security, journeys: o.journeys, browser: o.browser, audit: o.audit, evidence: evidenceOf(o) };
  return { r, o, v, row: { id: "b1", prompt: "A corner shop with cart and orders", spec: r.spec, qa: r.qa, flow: "", ...o.parts, verification: JSON.stringify(v) } };
}

describe("the documents of a verified build", () => {
  it("six documents: an overview, the SRS, diagrams, test and security reports, the compliance checklist", async () => {
    const { row } = await verifiedShop();
    const docs = documentsOfBuild(row);
    expect(docs.map((d) => d.path)).toEqual([...DOC_FILES]);
    const get = (p: string) => docs.find((d) => d.path === p)!.content;
    const srs = get("docs/SRS.md");
    expect(srs).toContain("Verified on 2026-12-21");
    expect(srs).toMatch(/\| FR-P-01 \| \/ \|/);
    expect(srs).toMatch(/\| FR-A-\d\d \| POST \/api\/upload \| Administrators \|/);
    expect(srs).toContain("NFR-SEC-01");
    expect(srs).toContain("## Appendix A"); // the AI's description stays, as an appendix
    const test = get("docs/TEST_REPORT.md");
    expect(test).toMatch(/\| typecheck \| TypeScript strict type check of every file \| ✅ passed \|/);
    expect(test).toContain("## 4. User journeys (22)");
    expect(test).toContain("The 17 logged-in attacks");
    expect(test).toContain("## 8. Not tested");
    expect(test).toContain("The real-browser checks did not run");
    const sec = get("docs/SECURITY_REPORT.md");
    expect(sec).toContain("## 3. Logged-in attacks (17)");
    expect(sec.match(/A customer cannot open another customer's order/g)).toHaveLength(1); // listed once, not twice
    expect(sec).toContain("✅ passed: nothing blocks publishing");
    expect(sec).toMatch(/Requests from other sites that change data are refused \(middleware\) \| yes/);
    expect(get("docs/DIAGRAMS.md").match(/```mermaid/g)).toHaveLength(4);
    if (process.env.SHOW_COMPLIANCE) (await import("node:fs")).writeFileSync(process.env.SHOW_COMPLIANCE, get("docs/COMPLIANCE.md"));
  }, 60_000);

  it("a page the sandbox opened counts as proof for that page", async () => {
    const { row, v } = await verifiedShop("secure");
    const srs = documentsOfBuild({ ...row, verification: JSON.stringify(v) }).find((d) => d.path === "docs/SRS.md")!.content;
    const opened = v.evidence.pages.filter((p) => p.ok).map((p) => p.route);
    expect(opened.length).toBeGreaterThan(0);
    expect(srs).toMatch(/✅ opens/);
  }, 60_000);

  it("a security gate that blocked says so, with its reasons", async () => {
    const { row, v } = await verifiedShop();
    const blocked = { ...v, security: { ...v.security!, blocked: true, reasons: ["[critical] A customer can open another customer's order (/api/orders/[id])"] } };
    const sec = documentsOfBuild({ ...row, verification: JSON.stringify(blocked) }).find((d) => d.path === "docs/SECURITY_REPORT.md")!.content;
    expect(sec).toContain("❌ BLOCKED: must not be published until fixed");
    expect(sec).toContain("another customer's order");
  }, 60_000);

  it("a build that was not verified never looks verified", () => {
    const files = assembleProject({ spec: "# Shop", qa: "", flow: "", frontend: "", backend: "", database: "" }).files;
    const docs = projectDocs({ buildId: "b2", appName: "Shop", idea: "x", spec: "# Shop", files, verification: null });
    for (const d of docs) expect(d.content).not.toMatch(/Verified on|✅ passed: nothing blocks/);
    expect(docs[0].content).toContain("Not verified");
    expect(docs.find((d) => d.path === "docs/TEST_REPORT.md")!.content).toContain("Nothing: this build was not verified.");
    expect(parseVerification("{broken")).toBeNull();
    expect(parseVerification(JSON.stringify({ status: "passed", checkedAt: "x", browserShots: [{ png: "AAAA" }] }))).not.toHaveProperty("browserShots");
  });

  it("text from the AI cannot break a diagram", () => {
    const mw = { present: false, privatePages: [], adminGate: false, crossSiteGuard: false, sizeLimit: false, headers: [] };
    const page = (route: string, title: string | null) => ({ route, file: "x", access: "public" as const, title, links: [] });
    const map = siteMap({ pages: [page("/", 'Shop "best" <b>bold</b>\nline two'), page("/about", null)], apis: [], models: [], enums: [], roles: [], middleware: mw });
    const node = map.split("\n").find((l) => l.includes("p0["))!;
    expect(node).toContain("#quot;best#quot;"); // a quote would end the label early
    expect(node).not.toMatch(/<b>|\n/);
    expect(map.split("\n").filter((l) => /^\s*p\d+\[/.test(l)).length).toBe(2); // one line per page, nothing split
  });
});

describe("evidence kept with each build", () => {
  it("long texts are shortened and lists capped", () => {
    const report = { version: 1, ok: true, degraded: false, durationMs: 1, node: "v22", files: 3, steps: [{ name: "build", status: "ok", ms: 5, output: "x".repeat(10_000) }], pages: [], security: { probes: Array.from({ length: 120 }, (_, i) => ({ id: "p" + i, title: "t", severity: "high", status: "pass", evidence: "e".repeat(2000) })), audit: null } };
    const e = evidenceOf({ report: report as never, rounds: [] });
    expect(e.probes).toHaveLength(80);
    expect(e.probes[0].evidence!.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(e)).not.toContain("x".repeat(100)); // raw tool output is not kept
  });
});

describe("delivery", () => {
  it("documents replace files of the same name and are added to the project", () => {
    const merged = withDocuments([f("README.md", "a"), f("docs/SRS.md", "old")], [f("docs/SRS.md", "new"), f("docs/README.md", "d")]);
    expect(merged.map((x) => `${x.path}=${x.content}`)).toEqual(["README.md=a", "docs/SRS.md=new", "docs/README.md=d"]);
  });

  it("the ZIP takes only docs/ files from the server, and still downloads when they cannot be made", async () => {
    const { buildProjectZip } = await import("@/app/orchestrate/editor/exportZip");
    const JSZip = (await import("jszip")).default;
    const parts = { spec: "# Shop", qa: "", flow: "", frontend: "", backend: "", database: "" };
    const fetchFn = vi.fn(async (url: string) =>
      String(url).includes("/documents")
        ? new Response(JSON.stringify({ files: [{ path: "docs/SRS.md", content: "# SRS" }, { path: "package.json", content: "{evil}" }, { path: "../x", content: "y" }] }))
        : new Response("{}", { status: 500 })
    );
    const { blob } = await buildProjectZip(parts, "postgresql", "h1", fetchFn as unknown as typeof fetch);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(await zip.file("docs/SRS.md")!.async("string")).toBe("# SRS");
    expect(await zip.file("package.json")!.async("string")).not.toBe("{evil}");
    expect(zip.file("../x")).toBeNull();
    const down = await buildProjectZip(parts, "postgresql", "h1", (async () => { throw new Error("offline"); }) as unknown as typeof fetch);
    expect((await JSZip.loadAsync(await down.blob.arrayBuffer())).file("docs/SRS.md")).toBeNull();
  });

  it("deploys, the GitHub push and the ZIP all carry the documents", () => {
    expect(fs.readFileSync("app/api/deploy/route.ts", "utf8").match(/withDocuments\(project\.files, documentsOfBuild\(row\)\)/g)).toHaveLength(2);
    expect(fs.readFileSync("app/orchestrate/EditorClient.tsx", "utf8")).toMatch(/withDocuments\(collectProjectFiles\(\)\.files, docs\)/);
    expect(fs.readFileSync("app/orchestrate/editor/exportZip.ts", "utf8")).toMatch(/documentsOf\(historyId, fetchImpl\)/);
  });

  it("the documents API: owner only, paid plans only, finished builds only", async () => {
    const { GET } = await import("@/app/api/history/[id]/documents/route");
    const call = () => GET(new Request("http://x/api/history/b1/documents"), { params: Promise.resolve({ id: "b1" }) });
    mocks.auth.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    mocks.user.mockResolvedValue({ tier: "FREE" });
    expect((await call()).status).toBe(403);
    mocks.user.mockResolvedValue({ tier: "PRO" });
    mocks.row.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    expect(mocks.row).toHaveBeenLastCalledWith({ where: { id: "b1", userId: "u1" } }); // someone else's build is "not found"
    mocks.row.mockResolvedValue({ id: "b1", status: "BUILDING", prompt: "", spec: "", qa: "", flow: "", frontend: "", backend: "", database: "", verification: null });
    expect((await call()).status).toBe(409);
    mocks.row.mockResolvedValue({ id: "b1", status: "DONE", prompt: "Shop", spec: "# Shop", qa: "", flow: "", frontend: "", backend: "", database: "", verification: null });
    const ok = await call();
    expect(ok.status).toBe(200);
    expect((await ok.json()).files.map((x: GenFile) => x.path)).toEqual([...DOC_FILES]);
  });
});

describe("the Documents page", () => {
  it("draws tables and keeps text as text (no HTML from a document reaches the page)", async () => {
    const { MarkdownDoc } = await import("@/components/DocumentsView");
    const html = renderToString(createElement(MarkdownDoc, { text: "# T\n\n| A | B |\n| --- | --- |\n| x \\| y | <img src=x onerror=alert(1)> |\n\n- **bold** and `code` and [SRS](SRS.md) and [site](javascript:alert(1))", onDoc: () => {} }));
    expect(html).toContain("<table");
    expect(html).toContain("x | y");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<strong");
  });
});
