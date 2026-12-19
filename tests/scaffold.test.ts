import { describe, expect, it } from "vitest";
import { PINNED_VERSIONS, scaffoldFiles } from "@/lib/scaffold";

const get = (path: string) => scaffoldFiles("Demo").find((f) => f.path === path)!.content;

describe("generated project scaffold", () => {
  it("does not hide compile errors", () => {
    const cfg = get("next.config.mjs");
    expect(cfg).not.toMatch(/ignoreBuildErrors/);
    expect(cfg).not.toMatch(/ignoreDuringBuilds/);
  });

  it("pins every dependency to an exact version", () => {
    const pkg = JSON.parse(get("package.json"));
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.keys(all).length).toBeGreaterThan(10);
    for (const [name, v] of Object.entries(all)) expect(v, name).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("uses the pinned version table and stays on Next 15 (middleware.ts is only valid there)", () => {
    const pkg = JSON.parse(get("package.json"));
    expect(pkg.dependencies.next).toBe(PINNED_VERSIONS.next);
    expect(PINNED_VERSIONS.next.startsWith("15.")).toBe(true);
    expect(scaffoldFiles("Demo").some((f) => f.path === "middleware.ts")).toBe(true);
  });

  it("has a typecheck script so the sandbox and the user can run it", () => {
    expect(JSON.parse(get("package.json")).scripts.typecheck).toBe("tsc --noEmit");
  });
});

describe("generated middleware (the platform's request protections)", () => {
  const mw = () => get("middleware.ts");

  it("limits request bodies: 1 MB for API calls, more for uploads, and none for signed webhooks", () => {
    expect(mw()).toContain("1_000_000");
    expect(mw()).toContain("8_000_000");
    expect(mw()).toContain("status: 413");
    expect(mw()).toContain("status: 411");
  });

  it("its regular expressions are real escapes (a doubled backslash would silently turn a protection off)", () => {
    expect(mw()).toContain("/^\\/api\\/(webhooks?|stripe|razorpay)(\\/|$)/");
    expect(mw()).toContain("/^\\/api\\/(uploads?|files?)(\\/|$)/");
    expect(mw()).not.toContain("\\\\/api"); // two backslashes in the generated file
  });

  it("the regular expressions behave: uploads get the large limit, webhooks are exempt, other API routes are not", () => {
    const upload = /^\/api\/(uploads?|files?)(\/|$)/;
    const webhook = /^\/api\/(webhooks?|stripe|razorpay)(\/|$)/;
    for (const p of ["/api/upload", "/api/uploads/avatar", "/api/files"]) expect(upload.test(p), p).toBe(true);
    for (const p of ["/api/uploader", "/api/items", "/api/auth/login"]) expect(upload.test(p), p).toBe(false);
    for (const p of ["/api/webhooks/stripe", "/api/stripe", "/api/razorpay/verify"]) expect(webhook.test(p), p).toBe(true);
    for (const p of ["/api/items", "/api/webhooksfake"]) expect(webhook.test(p), p).toBe(false);
  });

  it("still has the other protections: cross-site request refusal, admin session gate, security headers", () => {
    expect(mw()).toMatch(/Cross-site request blocked/);
    expect(mw()).toContain("/api/admin/");
    expect(mw()).toMatch(/x-content-type-options/i);
  });
});
