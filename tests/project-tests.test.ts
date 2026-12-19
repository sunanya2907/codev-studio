import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JOURNEYS_SOURCE } from "@/lib/journeys-source";
import { PROJECT_TEST_PATHS, projectTestFiles } from "@/lib/project-tests";
import { fixerProtectedPaths } from "@/lib/project";
import { scaffoldFiles } from "@/lib/scaffold";
import { scanSecrets } from "@/lib/build/security/secrets";

describe("tests shipped inside every exported project", () => {
  it("the shipped journey tester is EXACTLY the one the sandbox runs (run scripts/sync-journeys-source.mjs after changing it)", () => {
    expect(JOURNEYS_SOURCE).toBe(readFileSync("sandbox/journeys.mjs", "utf8").replace(/\r\n/g, "\n"));
  });

  it("every project gets the tester, its runner, TESTING.md and an npm script", () => {
    const files = scaffoldFiles("Corner Shop");
    for (const p of PROJECT_TEST_PATHS) expect(files.map((f) => f.path)).toContain(p);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content);
    expect(pkg.scripts["test:journeys"]).toBe("node tests/run-journeys.mjs");
    expect(files.find((f) => f.path === "README.md")!.content).toMatch(/npm run test:journeys/);
  });

  it("the AI and the Fixer cannot rewrite the tests (a 'fix' that weakens the check would hide real bugs)", () => {
    const protectedPaths = fixerProtectedPaths("Corner Shop");
    for (const p of PROJECT_TEST_PATHS) expect(protectedPaths.has(p)).toBe(true);
  });

  it("the runner refuses a remote site unless told to, and loads only route files, the SRS and the schema", () => {
    const runner = projectTestFiles().find((f) => f.path === "tests/run-journeys.mjs")!.content;
    expect(runner).toMatch(/not this computer/);
    expect(runner).toContain('PGTZ: "UTC"'); // or an "expired" reset link is planted hours in the future outside of UTC
    expect(runner).toMatch(/--yes/);
    expect(runner).toMatch(/route\\\.\(ts\|js\)\$/);
    expect(runner).toMatch(/"SRS\.md", "prisma\/schema\.prisma"/);
    expect(runner).toMatch(/process\.exit\(v\.failing\.length \? 1 : 0\)/);
  });

  it("the shipped files never trip the secret scan of the build", () => {
    expect(scanSecrets(projectTestFiles())).toEqual([]);
  });
});
