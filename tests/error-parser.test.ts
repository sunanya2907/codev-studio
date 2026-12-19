// The parser is tested against REAL runner reports (tests/fixtures/runner-reports): each was produced by running
// sandbox/runner.mjs on a project with one known defect. See scripts/sample-project.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { describeErrors, fileOfRoute, parseReport, parseStepErrors, routeOfFile, stripAnsi } from "@/lib/build/error-parser";
import type { RunnerReport } from "@/lib/build/verify-types";

const report = (name: string): RunnerReport => JSON.parse(readFileSync(`tests/fixtures/runner-reports/${name}.json`, "utf8"));
const FILES = ["app/page.tsx", "app/login/page.tsx", "app/shop/page.tsx", "app/(shop)/cart/page.tsx", "app/api/items/route.ts", "prisma/schema.prisma"];

describe("a passing report", () => {
  it("has no errors, even though steps were skipped (no database on this machine)", () => {
    const r = report("nodb");
    expect(r.ok).toBe(true);
    expect(r.degraded).toBe(true);
    expect(parseReport(r, FILES)).toEqual([]);
  });
});

describe("type checker errors (tsc)", () => {
  it("type error: file, line, column, code", () => {
    expect(parseReport(report("type-error"), FILES)).toEqual([{ step: "typecheck", file: "app/page.tsx", line: 1, column: 40, code: "TS2322", message: "Type 'string' is not assignable to type 'number'.", fixable: true }]);
  });
  it("missing module", () => {
    const [e] = parseReport(report("missing-module"), FILES);
    expect(e).toMatchObject({ file: "app/page.tsx", code: "TS2307", message: expect.stringContaining("@/components/Banner") });
  });
  it("broken JSX", () => {
    expect(parseReport(report("syntax-error"), FILES)[0]).toMatchObject({ file: "app/page.tsx", code: "TS17008", message: expect.stringContaining("no corresponding closing tag") });
  });
});

describe("next build errors that the type checker does not see", () => {
  it("a hook in a server component: file and line from the compiler", () => {
    const errs = parseReport(report("build-boundary"), FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ step: "build", file: "app/page.tsx", line: 1, column: 1, message: expect.stringContaining("needs `useState`") });
    expect(errs[0].message).toContain("use client");
  });
  it("useSearchParams without Suspense: the page URL is mapped to its file", () => {
    const errs = parseReport(report("build-suspense"), FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ file: "app/page.tsx", message: expect.stringMatching(/useSearchParams[\s\S]*Suspense/) });
  });
  it("when the specific cause (Suspense) is known, the generic prerender error is not added as a second, vaguer entry", () => {
    const step = { name: "build", status: "failed" as const, ms: 1, output: ' ⨯ useSearchParams() should be wrapped in a suspense boundary at page "/". Read more: https://nextjs.org/x\nError occurred prerendering page "/". Read more: https://nextjs.org/docs/messages/prerender-error\nTypeError: something else entirely\n' };
    const errs = parseStepErrors(step, FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0].message).toContain("useSearchParams");
  });
  it("a page that crashes while Next prerenders it", () => {
    const errs = parseReport(report("build-prerender"), FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ file: "app/page.tsx", message: expect.stringContaining("Cannot read properties of undefined (reading 'b')") });
  });
  it("ignores the noise of the sandbox's stand-in database engine", () => {
    for (const name of ["build-suspense", "build-prerender"]) {
      expect(JSON.stringify(parseReport(report(name), FILES))).not.toMatch(/Unable to require|fake\.so/);
    }
  });
});

describe("schema errors (prisma)", () => {
  it("an unknown type: points at the schema line, without colour codes", () => {
    const errs = parseReport(report("schema-error"), FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ step: "prisma-validate", file: "prisma/schema.prisma", line: 16, fixable: true });
    expect(errs[0].message).toMatch(/Type "Owner" is neither a built-in type/);
    expect(errs[0].message).not.toMatch(/\u001b|\[1;/);
  });
  it("the runner's own schema guard lines (evil generator, wrong datasource)", () => {
    const step = { name: "prisma-validate", status: "failed" as const, ms: 0, output: 'prisma/schema.prisma:2: generator provider "node ./pwn.js" is not allowed; use "prisma-client-js".\nprisma/schema.prisma:7: the datasource url must be env("DATABASE_URL").' };
    expect(parseStepErrors(step)).toEqual([
      expect.objectContaining({ file: "prisma/schema.prisma", line: 2, message: expect.stringContaining("not allowed") }),
      expect.objectContaining({ file: "prisma/schema.prisma", line: 7 }),
    ]);
  });
  it("a database that cannot be reached is not the code's fault", () => {
    const step = { name: "db-push", status: "failed" as const, ms: 1, output: "Error: P1001: Can't reach database server at `127.0.0.1:5432`" };
    expect(parseStepErrors(step)[0]).toMatchObject({ fixable: false });
    const engine = { name: "prisma-generate", status: "failed" as const, ms: 1, output: "Error: request to https://binaries.prisma.sh/... failed, reason: getaddrinfo ENOTFOUND" };
    expect(parseStepErrors(engine)[0].fixable).toBe(false); // engine download problem
    const model = { name: "db-push", status: "failed" as const, ms: 1, output: "Error: P2002 something about a model" };
    expect(parseStepErrors(model)[0].fixable).toBe(true);
  });
});

describe("runtime errors found by opening the pages (smoke test)", () => {
  it("a page that returns 500: file of the page and the real error from the server log", () => {
    const errs = parseReport(report("runtime-crash"), FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ step: "smoke", file: "app/shop/page.tsx" });
    expect(errs[0].message).toContain("Opening /shop fails: 500");
    expect(errs[0].message).toContain("Cannot read properties of undefined (reading 'map')");
    expect(errs[0].message).not.toMatch(/fake\.so/);
  });
  it("an API route that crashes maps to its route file", () => {
    const step = { name: "smoke", status: "failed" as const, ms: 1, output: "GET /api/items -> 500\n--- server log ---\n ⨯ TypeError: Cannot read properties of undefined (reading 'findMany')" };
    expect(parseStepErrors(step, FILES)[0]).toMatchObject({ file: "app/api/items/route.ts", message: expect.stringContaining("findMany") });
  });
});

describe("seed failures", () => {
  it("point at the schema and tell the Fixer what the seed needs (real report: the seed ran but could not create the admin)", () => {
    const errs = parseReport(report("seed-fail"), FILES);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ step: "seed", file: "prisma/schema.prisma", fixable: true });
    expect(errs[0].message).toContain("could not create the admin account");
    expect(errs[0].message).toContain("model User with the fields id, email (unique), name, passwordHash and role");
  });
  it("keeps the real reason that Prisma prints after 'Seed skipped'", () => {
    const step = { name: "seed", status: "failed" as const, ms: 1, output: "Seed skipped: \nInvalid `prisma.user.create()` invocation:\n\nUnknown argument `passwordHash`. Available options are marked with ?." };
    expect(parseStepErrors(step)[0].message).toContain("Unknown argument `passwordHash`");
  });
});

describe("security findings (real reports: the sandbox attacked a running site)", () => {
  const SEC_FILES = ["app/page.tsx", "app/search/page.tsx", "app/api/items/route.ts", "app/api/go/route.ts", "app/api/auth/login/route.ts", "app/api/admin/users/route.ts"];
  const cases: [string, string, string, string][] = [
    ["sec-admin-open", "admin-access", "app/api/admin/users/route.ts", "GET with forged session cookie answered 200"],
    ["sec-login", "login-bruteforce", "app/api/auth/login/route.ts", "never answered 429"],
    ["sec-redirect", "open-redirect", "app/api/go/route.ts", "redirects to https://evil.example/pwn"],
    ["sec-xss", "xss-reflected", "app/search/page.tsx", "came back unescaped"],
    ["sec-leak", "secret-leak", "app/api/items/route.ts", "passwordHash"],
  ];
  for (const [name, code, file, evidence] of cases) {
    it(`${name}: one error for the Fixer, pointing at ${file}`, () => {
      const errs = parseReport(report(name), SEC_FILES);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toMatchObject({ step: "security", code, file, fixable: true });
      expect(errs[0].message).toContain(evidence);
      expect(errs[0].message).toMatch(/^\[(critical|high)\]/);
    });
  }

  it("the secure site has no errors at all", () => {
    expect(parseReport(report("secure"), SEC_FILES)).toEqual([]);
  });

  it("failures of the platform's own protections (CSRF, headers, size limit) are NOT sent to the AI: it cannot change them", () => {
    const r = { ...report("secure"), ok: false, steps: [{ name: "security", status: "failed" as const, ms: 0, output: "x" }], security: { audit: null, probes: [{ id: "csrf", title: "Cross-site requests that change data are refused", severity: "high" as const, status: "fail" as const, route: "POST /api/items", evidence: "answered 200" }] } };
    expect(parseReport(r, SEC_FILES)).toEqual([expect.objectContaining({ code: "csrf", file: "app/api/items/route.ts", fixable: false })]);
  });

  it("medium and low findings do not become errors", () => {
    const r = { ...report("secure"), ok: false, steps: [{ name: "security", status: "failed" as const, ms: 0, output: "x" }], security: { audit: null, probes: [{ id: "headers", title: "h", severity: "medium" as const, status: "fail" as const, evidence: "missing" }] } };
    expect(parseReport(r, SEC_FILES).filter((e) => e.step === "security")).toEqual([]);
  });
});

describe("failures that are not about the code", () => {
  it("timeouts, install failures and runner crashes are marked unfixable", () => {
    expect(parseStepErrors({ name: "build", status: "failed", ms: 1, output: "x", timedOut: true })[0].fixable).toBe(false);
    expect(parseStepErrors({ name: "install", status: "failed", ms: 1, output: "npm error code ETIMEDOUT" })[0].fixable).toBe(false);
    expect(parseStepErrors({ name: "runner", status: "failed", ms: 1, output: "boom" })[0].fixable).toBe(false);
  });
});

describe("robustness", () => {
  it("an unknown build failure still produces an error with the useful text", () => {
    const step = { name: "build", status: "failed" as const, ms: 1, output: "   Creating an optimized production build ...\nFailed to compile.\n\nSomething nobody has seen before happened.\n" };
    const [e] = parseStepErrors(step);
    expect(e.message).toContain("Something nobody has seen before");
    expect(e.fixable).toBe(true);
  });
  it("a failed report with no failed step gets an unfixable 'no reason' error", () => {
    const r = { ...report("nodb"), ok: false };
    expect(parseReport(r)).toEqual([expect.objectContaining({ step: "runner", fixable: false })]);
  });
  it("de-duplicates and caps the list", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `app/a${i}.tsx(1,1): error TS2304: Cannot find name 'x${i}'.`).join("\n") + "\n" + "app/a0.tsx(1,1): error TS2304: Cannot find name 'x0'.";
    const r = { ...report("nodb"), ok: false, steps: [{ name: "typecheck", status: "failed" as const, ms: 1, output: lines }] };
    expect(parseReport(r)).toHaveLength(25);
  });
  it("joins the continuation lines of long tsc messages", () => {
    const step = { name: "typecheck", status: "failed" as const, ms: 1, output: "app/x.tsx(3,5): error TS2322: Type 'A' is not assignable to type 'B'.\n  Types of property 'c' are incompatible.\n    Type 'string' is not assignable to type 'number'.\napp/y.tsx(1,1): error TS2304: Cannot find name 'z'." };
    const errs = parseStepErrors(step);
    expect(errs).toHaveLength(2);
    expect(errs[0].message).toContain("Types of property 'c' are incompatible");
  });
});

describe("route helpers and text", () => {
  it("maps files to routes and back", () => {
    expect(routeOfFile("app/page.tsx")).toBe("/");
    expect(routeOfFile("app/(shop)/cart/page.tsx")).toBe("/cart");
    expect(routeOfFile("app/api/items/route.ts")).toBe("/api/items");
    expect(routeOfFile("lib/db.ts")).toBeNull();
    expect(fileOfRoute("/cart", FILES)).toBe("app/(shop)/cart/page.tsx");
    expect(fileOfRoute("/shop/", FILES)).toBe("app/shop/page.tsx");
    expect(fileOfRoute("/nope", FILES)).toBeUndefined();
  });
  it("describes errors briefly", () => {
    const text = describeErrors(parseReport(report("type-error")));
    expect(text).toBe("- app/page.tsx:1: Type 'string' is not assignable to type 'number'.");
    expect(stripAnsi("\u001b[1;91mred\u001b[0m")).toBe("red");
  });
});
