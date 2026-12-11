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
