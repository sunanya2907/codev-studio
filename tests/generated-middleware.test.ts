// The generated site's middleware is code that protects EVERY generated website, so it is tested by RUNNING it: the real emitted
// source is compiled and called with real Next.js request objects. (The sandbox probes prove the same thing against a running site;
// this test is the fast one that runs on every `npm test`.)
import { createRequire } from "node:module";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { scaffoldFiles } from "@/lib/scaffold";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server") as typeof import("next/server");

function load(): (req: InstanceType<typeof NextRequest>) => Response | undefined | void {
  const source = scaffoldFiles("Demo").find((f) => f.path === "middleware.ts")!.content;
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} as Record<string, unknown> };
  new Function("require", "module", "exports", js)(require, mod, mod.exports);
  return mod.exports.middleware as never;
}
const middleware = load();

const req = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`http://localhost:3000${path}`, { method: init.method ?? "GET", headers: { host: "localhost:3000", ...init.headers } });
const status = (r: Response | undefined | void) => (r instanceof Response ? r.status : 200); // a NextResponse.next() is "let it through" (200)

describe("the emitted middleware, executed", () => {
  it("refuses a request body over 1 MB on API routes (413), the protection against memory-exhaustion attacks", () => {
    const big = req("/api/items", { method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json", "content-length": "2000000" } });
    expect(status(middleware(big))).toBe(413);
    const ok = req("/api/items", { method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json", "content-length": "900000" } });
    expect(status(middleware(ok))).toBe(200);
  });

  it("uploads may be larger (up to 8 MB) but not unlimited", () => {
    const h = { origin: "http://localhost:3000", "content-type": "multipart/form-data" };
    expect(status(middleware(req("/api/upload", { method: "POST", headers: { ...h, "content-length": "5000000" } })))).toBe(200);
    expect(status(middleware(req("/api/upload", { method: "POST", headers: { ...h, "content-length": "9000000" } })))).toBe(413);
  });

  it("signed webhooks are exempt from the size limit and from the origin check", () => {
    const r = req("/api/webhooks/stripe", { method: "POST", headers: { origin: "https://stripe.com", "content-length": "3000000" } });
    expect(status(middleware(r))).toBe(200);
  });

  it("a chunked body without a length is refused (411): the limit could not be applied to it", () => {
    const chunked = req("/api/items", { method: "POST", headers: { origin: "http://localhost:3000", "transfer-encoding": "chunked" } });
    expect(status(middleware(chunked))).toBe(411);
  });

  it("GET requests are never size-limited", () => {
    expect(status(middleware(req("/api/items", { headers: { "content-length": "9000000" } })))).toBe(200);
  });

  it("refuses a data-changing request that comes from another website (403) and allows the site's own", () => {
    expect(status(middleware(req("/api/items", { method: "POST", headers: { origin: "https://evil.example", "content-length": "2" } })))).toBe(403);
    expect(status(middleware(req("/api/items", { method: "DELETE", headers: { origin: "https://evil.example" } })))).toBe(403);
    expect(status(middleware(req("/api/items", { method: "POST", headers: { origin: "http://localhost:3000", "content-length": "2" } })))).toBe(200);
  });

  it("admin APIs without any session cookie answer 401 (a forged cookie passes THIS gate; every route must verify the token itself)", () => {
    expect(status(middleware(req("/api/admin/users")))).toBe(401);
    expect(status(middleware(req("/api/admin/users", { headers: { cookie: "session=forged.invalid.token" } })))).toBe(200);
  });

  it("sends the security headers", () => {
    const r = middleware(req("/")) as Response;
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-frame-options") || r.headers.get("content-security-policy")).toBeTruthy();
    expect(r.headers.get("referrer-policy")).toBeTruthy();
  });
});
