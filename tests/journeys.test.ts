import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contractShape, fillShape, findDeep, journeyVerdict, parsePrismaSchema, parseShape, runJourneys } from "../sandbox/journeys.mjs";
import { journeyErrors, parseReport } from "@/lib/build/error-parser";
import { journeyMarkdown, journeySummary } from "@/lib/build/journeys";
import { securitySummary } from "@/lib/build/security/gate";
import type { RunnerReport } from "@/lib/build/verify-types";
import { EXPECTED_FAILURE, SHOP_SCHEMA, SHOP_VARIANTS, shopProject } from "../scripts/shop-project";
import { ddl } from "../scripts/journey-local";

const report = (name: string): RunnerReport => JSON.parse(readFileSync(`tests/fixtures/runner-reports/${name}.json`, "utf8"));
const SPEC = shopProject("shop").files.find((f) => f.path === "SRS.md")!.content;

describe("reading request bodies from the contract (SRS section 6)", () => {
  it("shorthand, typed, quoted, optional and nested shapes", () => {
    expect(parseShape("{ email, password }")).toEqual({ email: { hint: "" }, password: { hint: "" } });
    expect(parseShape('{ "email": string, "password": string (min 8) }')).toEqual({ email: { hint: "string" }, password: { hint: "string min 8" } });
    expect(parseShape("{ name?: string, phone?: string }")).toEqual({ name: { hint: "string" }, phone: { hint: "string" } });
    expect(parseShape("{ items: [{ productId: string, qty: number }], shipping: { name, pincode } }")).toEqual({
      items: [{ productId: { hint: "string" }, qty: { hint: "number" } }],
      shipping: { name: { hint: "" }, pincode: { hint: "" } },
    });
    expect(parseShape("`{ settings: { key: value } }`")).toEqual({ settings: { key: { hint: "value" } } });
    expect(parseShape("none")).toBeNull();
    expect(parseShape("")).toBeNull();
  });

  it("finds the row for METHOD PATH in the contract's API table", () => {
    expect(contractShape(SPEC, "POST", "/api/auth/register")).toEqual({ name: { hint: "string" }, email: { hint: "string" }, password: { hint: "string" } });
    expect(Object.keys(contractShape(SPEC, "POST", "/api/orders")!)).toEqual(["items", "shipping"]);
    expect(Object.keys((contractShape(SPEC, "POST", "/api/orders") as { shipping: object }).shipping)).toEqual(["name", "phone", "line1", "city", "state", "pincode"]);
    // dynamic segments match whatever they are called ([id], [productId], :id, {id})
    expect(contractShape(SPEC, "PATCH", "/api/admin/products/[productId]")).toMatchObject({ name: {}, price: {}, stock: {}, active: {} });
    expect(contractShape(SPEC, "GET", "/api/products")).toBeNull(); // "none"
    expect(contractShape(SPEC, "POST", "/api/nothing-like-this")).toBeNull();
    expect(contractShape("no contract here", "POST", "/api/auth/login")).toBeNull();
  });

  it("other contract styles: ':id' paths, 'POST /api/x' in one cell, and no header row", () => {
    const spec = "## 6. API Contract\n| Endpoint | Auth | Body |\n|---|---|---|\n| `POST /api/bookings` | User | `{ slotId: string, notes?: string }` |\n| PATCH | /api/bookings/:id | User | { status } |\n## 7. Pages\n| POST | /api/bookings | x | { wrong } |";
    expect(contractShape(spec, "POST", "/api/bookings")).toEqual({ slotId: { hint: "string" }, notes: { hint: "string" } });
    expect(contractShape(spec, "PATCH", "/api/bookings/[bookingId]")).toEqual({ status: { hint: "" } });
  });

  it("fills a shape with realistic values chosen by field name", () => {
    const body = fillShape(contractShape(SPEC, "POST", "/api/orders"), { email: "a@example.com", name: "A", items: [{ productId: "p1", qty: 2 }] });
    expect(body).toEqual({ items: [{ productId: "p1", qty: 2 }], shipping: { name: "A", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" } });
    const misc = fillShape(parseShape("{ email, password, confirmPassword, currentPassword, token, avatarUrl, birthDate, count: number, agree: boolean, bio }"), { email: "e@x.com", password: "P", oldPassword: "OLD", token: "T" });
    expect(misc).toEqual({ email: "e@x.com", password: "P", confirmPassword: "P", currentPassword: "OLD", token: "T", avatarUrl: "https://example.com/journey.png", birthDate: "2000-01-01", count: 1, agree: true, bio: "Journey test value" });
  });
});

describe("reading the project's schema (ground truth for test data)", () => {
  const s = parsePrismaSchema(SHOP_SCHEMA);
  it("models, columns, relations and defaults", () => {
    expect(Object.keys(s.models)).toEqual(["User", "PasswordReset", "SiteSetting", "Product", "Order", "OrderItem"]);
    const order = s.models.Order;
    expect(order.fields.find((f: { name: string }) => f.name === "user")).toMatchObject({ isRelation: true, relationFields: ["userId"], relationRefs: ["id"] });
    expect(order.fields.find((f: { name: string }) => f.name === "items")).toMatchObject({ isRelation: true, list: true });
    expect(s.models.Product.fields.find((f: { name: string }) => f.name === "stock")).toMatchObject({ type: "Int", defaulted: true, isRelation: false });
    expect(s.models.User.fields.find((f: { name: string }) => f.name === "updatedAt")).toMatchObject({ updatedAt: true });
  });
  it("@map / @@map, enums and composite keys", () => {
    const t = parsePrismaSchema('enum Role {\n  USER\n  ADMIN\n}\nmodel A {\n  id String @id\n  role Role @default(USER)\n  full String @map("full_name")\n  @@map("people")\n  @@unique([role, full])\n}\nmodel B {\n  x Int\n  y Int\n  @@id([x, y])\n}');
    expect(t.enums.Role).toEqual(["USER", "ADMIN"]);
    expect(t.models.A).toMatchObject({ dbName: "people", uniques: [["role", "full"]], idFields: ["id"] });
    expect(t.models.A.fields.find((f: { name: string }) => f.name === "full")?.dbName).toBe("full_name");
    expect(t.models.B.idFields).toEqual(["x", "y"]);
  });
  it("the local harness turns it into the same tables `prisma db push` makes", () => {
    const sql = ddl(SHOP_SCHEMA);
    expect(sql.filter((x) => x.startsWith("CREATE TABLE"))).toHaveLength(6);
    expect(sql.find((x) => x.startsWith('CREATE TABLE "Product"'))).toMatch(/"stock" integer NOT NULL DEFAULT 0/);
    expect(sql.find((x) => x.startsWith('CREATE TABLE "User"'))).toMatch(/"role" text NOT NULL DEFAULT 'USER'.*"blockedAt" timestamp\(3\),/);
    expect(sql).toContain('ALTER TABLE "OrderItem" ADD FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE CASCADE');
    expect(sql.indexOf('CREATE UNIQUE INDEX ON "User" ("email")')).toBeGreaterThan(sql.findLastIndex((x) => x.startsWith("CREATE TABLE")));
  });
});

// ---------------------------------------------------------------- the tester's behaviour, with a fake site
type Handler = (method: string, path: string, body: unknown, cookie: string) => { status: number; body?: unknown; cookie?: string };
const fakeFetch = (h: Handler) =>
  (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const r = h(init.method ?? "GET", u.pathname, init.body ? JSON.parse(String(init.body)) : undefined, String((init.headers as Record<string, string>).Cookie ?? ""));
    const headers = new Headers({ "content-type": "application/json" });
    if (r.cookie) headers.append("set-cookie", r.cookie);
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status, headers });
  }) as unknown as typeof fetch;
const route = (path: string, methods: string[]) => ({ path: `app${path}/route.ts`, content: methods.map((m) => `export async function ${m}() {}`).join("\n") });

describe("the journey tester never gives a false pass or a false failure", () => {
  it("a project without the fixed auth endpoints fails with one clear finding", async () => {
    const { journeys, attacks } = await runJourneys({ base: "http://x", files: [route("/api/items", ["GET"])], fetchImpl: fakeFetch(() => ({ status: 404 })) });
    expect(journeys).toEqual([expect.objectContaining({ id: "auth", status: "fail", severity: "high" })]);
    expect(attacks).toEqual([]);
  });

  it("registration that crashes stops the run with the server's answer as evidence (nothing else can be tested without a user)", async () => {
    const files = [route("/api/auth/register", ["POST"]), route("/api/auth/login", ["POST"])];
    const { journeys } = await runJourneys({ base: "http://x", files, fetchImpl: fakeFetch(() => ({ status: 500, body: { error: "Something went wrong" } })) });
    expect(journeys).toHaveLength(1);
    expect(journeys[0]).toMatchObject({ id: "register", status: "fail" });
    expect(journeys[0].evidence).toContain("POST /api/auth/register -> 500 (Something went wrong)");
  });

  it("rate limiting (429) is a skip, never a failure", async () => {
    const files = [route("/api/auth/register", ["POST"]), route("/api/auth/login", ["POST"])];
    const { journeys } = await runJourneys({ base: "http://x", files, fetchImpl: fakeFetch(() => ({ status: 429 })) });
    expect(journeys).toEqual([expect.objectContaining({ id: "register", status: "skip" })]);
  });

  it("a site that is down (no response) fails, it does not pass", async () => {
    const files = [route("/api/auth/register", ["POST"]), route("/api/auth/login", ["POST"])];
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const { journeys } = await runJourneys({ base: "http://x", files, fetchImpl: down });
    expect(journeys[0]).toMatchObject({ id: "register", status: "fail" });
  });

  it("logs the visitor in with the session cookie, and logout must clear it", async () => {
    // a tiny honest site: register sets a cookie, me reads it, logout clears it
    const users = new Map<string, string>();
    const h: Handler = (m, p, body, cookie) => {
      const b = body as { email?: string; password?: string };
      const who = /sid=([^;]+)/.exec(cookie)?.[1];
      if (p === "/api/auth/register") {
        if (users.has(b.email!)) return { status: 409 };
        if ((b.password ?? "").length < 8) return { status: 400 };
        users.set(b.email!, b.password!);
        return { status: 201, body: { user: { id: b.email, email: b.email } }, cookie: `sid=${b.email}; Path=/; HttpOnly` };
      }
      if (p === "/api/auth/login") return users.get(b.email!) === b.password ? { status: 200, body: { ok: true }, cookie: `sid=${b.email}; Path=/; HttpOnly` } : { status: 401 };
      if (p === "/api/auth/me") return { status: 200, body: { user: who ? { id: who, email: who } : null } };
      // a non-empty value with Max-Age=0 (a common way to delete a cookie): the jar must drop it, like a browser does
      if (p === "/api/auth/logout") return { status: 200, body: { ok: true }, cookie: "sid=deleted; Path=/; Max-Age=0" };
      return { status: 404 };
    };
    const files = ["/api/auth/register", "/api/auth/login", "/api/auth/logout"].map((p) => route(p, ["POST"])).concat(route("/api/auth/me", ["GET"]));
    const { journeys, attacks } = await runJourneys({ base: "http://x", files, fetchImpl: fakeFetch(h) });
    const by = Object.fromEntries([...journeys, ...attacks].map((j) => [j.id, j.status]));
    expect(by).toMatchObject({ register: "pass", me: "pass", "me-anonymous": "pass", "register-duplicate": "pass", "register-weak": "pass", logout: "pass", login: "pass", "login-wrong-password": "pass" });
    // missing routes are reported as missing, not silently passed
    expect(journeys.find((j: { id: string }) => j.id === "admin-login")).toMatchObject({ status: "fail", evidence: expect.stringContaining("no POST /api/auth/admin-login") });
    expect(journeys.find((j: { id: string }) => j.id === "reset")).toMatchObject({ status: "fail" });
  });

  for (const [label, expire] of [["Max-Age=0", "Max-Age=0"], ["an Expires date in the past", "Expires=Thu, 01 Jan 1970 00:00:00 GMT"]]) {
    it(`a cookie deleted with ${label} is dropped like a browser does, even when it still holds the old token (no false logout failure)`, async () => {
      const users = new Set<string>();
      const h: Handler = (m, p, body, cookie) => {
        const b = body as { email?: string; password?: string };
        const who = /sid=([^;]+)/.exec(cookie)?.[1];
        if (p === "/api/auth/register") {
          if (users.has(b.email!) || (b.password ?? "").length < 8) return { status: 409 };
          users.add(b.email!);
          return { status: 201, body: { ok: true }, cookie: `sid=${b.email}; Path=/` };
        }
        if (p === "/api/auth/login") return { status: 200, body: { ok: true }, cookie: `sid=${b.email}; Path=/` };
        if (p === "/api/auth/me") return { status: 200, body: { user: who && users.has(who) ? { id: who, email: who } : null } };
        if (p === "/api/auth/logout") return { status: 200, body: { ok: true }, cookie: `sid=${who}; Path=/; ${expire}` };
        return { status: 404 };
      };
      const files = ["/api/auth/register", "/api/auth/login", "/api/auth/logout"].map((p) => route(p, ["POST"])).concat(route("/api/auth/me", ["GET"]));
      const { journeys } = await runJourneys({ base: "http://x", files, fetchImpl: fakeFetch(h) });
      expect(journeys.find((j: { id: string }) => j.id === "logout")).toMatchObject({ status: "pass" });
    });
  }

  it("findDeep finds the user / order object wherever the API puts it", () => {
    expect(findDeep({ data: { user: { id: 1, email: "a@b.c" } } }, (o: { email?: string }) => o.email === "a@b.c")).toEqual({ id: 1, email: "a@b.c" });
    expect(findDeep([{ x: 1 }, { order: { id: "o", total: 5 } }], (o: { total?: number }) => o.total === 5)).toEqual({ id: "o", total: 5 });
    expect(findDeep(null, () => true)).toBeNull();
  });

  it("verdict: critical / high failures fail the check, medium ones are reported", () => {
    const v = journeyVerdict([{ id: "a", severity: "high", status: "fail" }, { id: "b", severity: "medium", status: "fail" }, { id: "c", severity: "critical", status: "pass" }, { id: "d", severity: "high", status: "skip" }]);
    expect(v.failing.map((x: { id: string }) => x.id)).toEqual(["a"]);
    expect(v.warnings.map((x: { id: string }) => x.id)).toEqual(["b"]);
    expect([v.passed, v.skipped]).toEqual([1, 1]);
  });
});

describe("the reference shop: every flaw has the check that must catch it", () => {
  it("each flawed variant lists its expected failure, and the good shop has every fixed endpoint", () => {
    for (const v of SHOP_VARIANTS) if (v !== "shop") expect(EXPECTED_FAILURE[v].length).toBeGreaterThan(0);
    const paths = shopProject("shop").files.map((f) => f.path);
    for (const p of ["register", "login", "admin-login", "logout", "me", "forgot-password", "reset-password"]) expect(paths).toContain(`app/api/auth/${p}/route.ts`);
  });
});

// ---------------------------------------------------------------- what the studio makes of REAL journey results
describe("real journey reports (recorded from the local harness on PostgreSQL)", () => {
  const files = shopProject("shop").files.map((f) => f.path);

  it("the good shop: the report passes, nothing goes to the Fixer, the gate is open", () => {
    const r = report("journeys-shop");
    expect(r.ok).toBe(true);
    expect(parseReport(r, files)).toEqual([]);
    const s = securitySummary(r, [], [], new Date("2026-12-01"));
    expect(s.reasons.filter((x) => /journey/.test(x))).toEqual([]);
    const j = journeySummary(r)!;
    expect(j).toMatchObject({ tested: true, failed: 0, skipped: 0 });
    expect(j.passed).toBe(39);
  });

  it("logout that does not sign out: one Fixer error, pointing at the logout route", () => {
    const errors = parseReport(report("journeys-logout"), files);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ step: "journeys", code: "logout", file: "app/api/auth/logout/route.ts", fixable: true });
    expect(errors[0].message).toMatch(/still signed in.*clearSessionCookie/);
  });

  it("IDOR: a security error on the order route with the exact fix, and the gate blocks", () => {
    const r = report("journeys-idor");
    const errors = parseReport(r, files);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ step: "security", code: "idor-order", file: "app/api/orders/[id]/route.ts", fixable: true });
    expect(errors[0].message).toMatch(/where: \{ id, userId: user\.id \}/);
    expect(securitySummary(r, [], [], new Date("2026-12-01")).reasons.join(" ")).toMatch(/\[critical\] A customer cannot open another customer's order \(\/api\/orders\/\[id\]\)/);
    expect(journeySummary(r)).toMatchObject({ tested: true, failed: 1 });
  });

  it("journeyErrors ignores passes, skips and medium findings", () => {
    expect(journeyErrors([{ id: "x", title: "t", severity: "medium", status: "fail" }, { id: "y", title: "t", severity: "high", status: "skip" }, { id: "z", title: "t", severity: "high", status: "pass" }])).toEqual([]);
  });

  it("the gate: with a database, a report WITHOUT journeys is not proof (blocked); without a database it is not required", () => {
    const withDb = { ...report("journeys-shop"), journeys: undefined };
    expect(securitySummary(withDb, [], [], new Date("2026-12-01")).reasons).toContain("The build was not journey-tested (no logged-in attack results).");
    const noDb = { ...withDb, steps: withDb.steps.map((s) => (s.name === "db-push" ? { ...s, status: "skipped" as const } : s)) };
    expect(securitySummary(noDb, [], [], new Date("2026-12-01")).reasons.filter((x) => /journey/.test(x))).toEqual([]);
  });

  it("the report section lists every check with its result and evidence (no table breakage)", () => {
    const md = journeyMarkdown(journeySummary(report("journeys-idor")));
    expect(md).toMatch(/^## User journeys and logged-in attacks/);
    expect(md).toMatch(/\| A customer cannot open another customer's order \| critical \| \*\*FAILED\*\* \|/);
    expect(md.split("\n").filter((l) => l.startsWith("| ")).every((l) => l.split(" | ").length === 4)).toBe(true);
    expect(journeyMarkdown(null)).toBe("");
    expect(journeyMarkdown({ tested: false, passed: 0, failed: 0, skipped: 0, warnings: [], checks: [] })).toMatch(/no database/);
  });
});
