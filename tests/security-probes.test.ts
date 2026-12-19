// The probes are tested against a small in-process HTTP server that behaves like a correctly secured generated site, with one
// switch per protection. Each probe must FAIL when exactly its protection is removed and must never PASS when the app is simply broken.
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { apiMethods, discoverRoutes, runSecurityProbes, summarizeAudit } from "../sandbox/probes.mjs";

type Vuln = Partial<Record<"noHeaders" | "noCsrf" | "adminOpen" | "adminTrustsAnyCookie" | "leakHash" | "noRateLimit" | "loginBypass" | "openRedirect" | "reflectXss" | "exposeEnv" | "noBodyLimit" | "stackLeak" | "corsOpen" | "crashAll", boolean>>;

const FILES = [
  { path: "app/page.tsx", content: "" },
  { path: "app/login/page.tsx", content: "" },
  { path: "app/shop/page.tsx", content: "" },
  { path: "app/api/auth/login/route.ts", content: "export async function POST() {}" },
  { path: "app/api/items/route.ts", content: "export async function GET() {}\nexport async function POST() {}" },
  { path: "app/api/admin/users/route.ts", content: "export async function GET() {}\nexport async function DELETE() {}" },
  { path: "app/api/webhooks/stripe/route.ts", content: "export async function POST() {}" },
  { path: "app/products/[id]/page.tsx", content: "" },
];

const servers: http.Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(v: Vuln = {}) {
  let logins = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size < 3_000_000) chunks.push(c as Buffer);
    }
    const reply = (status: number, body: string, headers: Record<string, string> = {}) => {
      const h: Record<string, string> = { "content-type": path.startsWith("/api/") ? "application/json" : "text/html", ...headers };
      if (!v.noHeaders) Object.assign(h, { "content-security-policy": "default-src 'self'; frame-ancestors 'none'", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "strict-origin-when-cross-origin" });
      if (v.corsOpen) Object.assign(h, { "access-control-allow-origin": String(req.headers.origin ?? "*"), "access-control-allow-credentials": "true" });
      res.writeHead(status, h);
      res.end(body);
    };
    if (v.crashAll) return reply(500, "boom");

    const host = req.headers.host;
    const write = !["GET", "HEAD", "OPTIONS"].includes(req.method ?? "GET");
    const webhook = /^\/api\/webhooks?\//.test(path);
    // ---- the platform's middleware ----
    if (path.startsWith("/api/") && write && !webhook) {
      if (!v.noCsrf && req.headers.origin && new URL(String(req.headers.origin)).host !== host) return reply(403, '{"error":"Cross-site request blocked."}');
      if (!v.noBodyLimit && Number(req.headers["content-length"] ?? 0) > 1_000_000) return reply(413, '{"error":"The request is too large."}');
    }
    const cookie = String(req.headers.cookie ?? "");
    if (path.startsWith("/api/admin/") && !cookie && !v.adminOpen) return reply(401, '{"error":"Please sign in."}');
    // ---- the generated routes ----
    if (path.startsWith("/api/admin/")) return v.adminOpen || v.adminTrustsAnyCookie ? reply(200, '[{"id":1,"email":"admin@example.com"}]') : reply(401, '{"error":"Please sign in."}'); // a real route verifies the token
    if (path === "/api/items") return reply(200, v.leakHash ? '[{"id":"1","title":"Tea","passwordHash":"$2a$10$abc"}]' : '[{"id":"1","title":"Tea"}]');
    if (path === "/api/auth/login") {
      logins++;
      if (v.loginBypass) return reply(200, '{"ok":true}', { "set-cookie": "session=abc; HttpOnly" });
      if (!v.noRateLimit && logins > 5) return reply(429, '{"error":"Too many attempts."}');
      return reply(401, '{"error":"Wrong email or password."}');
    }
    if (path === "/api/webhooks/stripe") return reply(400, "{}");
    if (path === "/.env") return v.exposeEnv ? reply(200, "DATABASE_URL=postgresql://u:p@h/db\nSESSION_SECRET=abc", { "content-type": "text/plain" }) : reply(404, "not found");
    if (path.startsWith("/api/")) return v.stackLeak ? reply(404, "Error: boom\n    at handler (/home/app/node_modules/next/server.js:10:5)") : reply(404, '{"error":"Not found"}');
    if (path === "/login" && v.openRedirect && url.searchParams.get("next")) return reply(302, "", { location: url.searchParams.get("next") as string });
    if (v.reflectXss) return reply(200, `<html><body>You searched for ${url.searchParams.get("q") ?? ""}</body></html>`);
    return reply(200, `<html><body>Hello ${(url.searchParams.get("q") ?? "").replace(/[<>"&]/g, (c) => `&#${c.charCodeAt(0)};`)}</body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const probe = (list: Awaited<ReturnType<typeof runSecurityProbes>>, id: string) => list.filter((p) => p.id === id);
const run = async (v: Vuln = {}) => runSecurityProbes({ base: await start(v), files: FILES, timeoutMs: 8000 });

describe("a correctly secured site", () => {
  it("passes every probe that applies and fails none", async () => {
    const probes = await run();
    expect(probes.filter((p) => p.status === "fail")).toEqual([]);
    for (const id of ["headers", "csrf", "admin-access", "secret-leak", "login-bypass", "login-bruteforce", "open-redirect", "xss-reflected", "exposed-files", "body-limit", "error-leak", "cors"]) {
      expect(probe(probes, id).length, id).toBeGreaterThan(0);
      expect(probe(probes, id).every((p) => p.status === "pass"), `${id}: ${JSON.stringify(probe(probes, id))}`).toBe(true);
    }
  });

  it("does not attack webhooks (their senders sign them instead) and does not invent routes with ids", async () => {
    const probes = await run();
    expect(probes.map((p) => p.route ?? "").join(" ")).not.toMatch(/webhooks|\[id\]/);
  });
});

describe("each protection, removed, is found", () => {
  const cases: [keyof Vuln, string, string][] = [
    ["noHeaders", "headers", "medium"],
    ["noCsrf", "csrf", "high"],
    ["adminOpen", "admin-access", "critical"],
    ["adminTrustsAnyCookie", "admin-access", "critical"],
    ["leakHash", "secret-leak", "critical"],
    ["noRateLimit", "login-bruteforce", "high"],
    ["loginBypass", "login-bypass", "critical"],
    ["openRedirect", "open-redirect", "high"],
    ["reflectXss", "xss-reflected", "high"],
    ["exposeEnv", "exposed-files", "critical"],
    ["noBodyLimit", "body-limit", "medium"],
    ["stackLeak", "error-leak", "medium"],
    ["corsOpen", "cors", "high"],
  ];
  for (const [flag, id, severity] of cases) {
    it(`${flag}: probe "${id}" fails (${severity}) and nothing else important does`, async () => {
      const probes = await run({ [flag]: true });
      const hit = probe(probes, id).filter((p) => p.status === "fail");
      expect(hit.length, JSON.stringify(probe(probes, id))).toBeGreaterThan(0);
      expect(hit[0].severity).toBe(severity);
      expect(hit[0].evidence).toBeTruthy();
      // the broken protection must not make unrelated high/critical probes fail (no false alarms)
      const others = probes.filter((p) => p.status === "fail" && p.id !== id && (p.severity === "high" || p.severity === "critical"));
      expect(others.map((p) => p.id), flag).toEqual([]);
    });
  }

  it("the forged-cookie attack names what it did", async () => {
    const hit = probe(await run({ adminTrustsAnyCookie: true }), "admin-access").find((p) => p.status === "fail")!;
    expect(hit.route).toBe("/api/admin/users");
    expect(hit.evidence).toMatch(/GET with forged session cookie answered 200/);
  });
});

describe("a broken app is never reported as secure", () => {
  it("when everything answers 500 the probes that need answers SKIP (not pass)", async () => {
    const probes = await run({ crashAll: true });
    expect(probe(probes, "headers")[0].status).toBe("skip");
    expect(probe(probes, "login-bruteforce")[0].status).toBe("skip");
    expect(probe(probes, "login-bypass")[0].status).toBe("skip");
    expect(probe(probes, "xss-reflected")[0].status).toBe("skip");
    expect(probe(probes, "secret-leak")[0].status).toBe("skip");
    expect(probes.filter((p) => p.status === "fail" && (p.severity === "critical" || p.severity === "high"))).toEqual([]);
  });

  it("a server that is not there at all gives skips, not passes", async () => {
    const probes = await runSecurityProbes({ base: "http://127.0.0.1:1", files: FILES, timeoutMs: 2000 });
    expect(probes.some((p) => p.status === "pass" && ["headers", "login-bypass", "secret-leak", "xss-reflected"].includes(p.id))).toBe(false);
  });
});

describe("route discovery and audit summary", () => {
  it("finds the exported methods of a route file", () => {
    expect(apiMethods("export async function GET() {}\nexport const POST = async () => {};\nexport function PATCH() {}\nfunction DELETE() {}").sort()).toEqual(["GET", "PATCH", "POST"]);
  });
  it("skips dynamic routes and route groups", () => {
    const r = discoverRoutes([...FILES, { path: "app/(shop)/cart/page.tsx", content: "" }, { path: "app/api/items/[id]/route.ts", content: "export async function GET() {}" }]);
    expect(r.pages).toEqual(["/", "/cart", "/login", "/shop"]);
    expect(r.apis.map((a: { route: string }) => a.route)).not.toContain("/api/items/[id]");
  });
  it("summarises a REAL `npm audit` of the pinned scaffold", () => {
    const s = summarizeAudit(JSON.parse(readFileSync("tests/fixtures/npm-audit-scaffold.json", "utf8")));
    expect(s.counts.high).toBeGreaterThanOrEqual(1);
    const zod = s.findings.find((f: { id: string }) => f.id === "GHSA-mrhx-c7xc-m3w5");
    expect(zod).toMatchObject({ package: "zod", severity: "high", range: "<4.6.6" });
    expect(new Set(s.findings.map((f: { package: string; id: string }) => `${f.package}|${f.id}`)).size).toBe(s.findings.length); // no duplicates
  });
  it("copes with an empty or broken audit answer", () => {
    expect(summarizeAudit({}).findings).toEqual([]);
    expect(summarizeAudit(null).counts).toEqual({ critical: 0, high: 0, moderate: 0, low: 0 });
  });
});
