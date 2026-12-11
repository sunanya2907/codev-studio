// Slow integration test (needs network, ~1 minute): a generated project must REALLY install, type-check and build.
// Off by default; CI runs it in its own job:   SMOKE_BUILD=1 npx vitest run tests/scaffold-build.test.ts
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assembleProject } from "@/lib/project";
import { applyQualityBackend, applyQualityFrontend } from "@/lib/quality";

const enabled = process.env.SMOKE_BUILD === "1";
const dir = path.join(os.tmpdir(), `buildcore-smoke-${process.pid}`);
const env = { ...process.env, DATABASE_URL: "postgresql://u:p@localhost:5432/smoke", SESSION_SECRET: "smoke-smoke-smoke-smoke-smoke-smoke-1234", NEXT_TELEMETRY_DISABLED: "1" };
const sh = (cmd: string) => execSync(cmd, { cwd: dir, env, stdio: "pipe", encoding: "utf8" });
const tryBuild = () => {
  try {
    return { ok: true, out: sh("npx next build 2>&1") };
  } catch (e: any) {
    return { ok: false, out: String(e.stdout || "") + String(e.stderr || "") };
  }
};

describe.skipIf(!enabled)("a generated project really builds", () => {
  beforeAll(() => {
    const frontend = applyQualityFrontend(
      `=== FILE: app/page.tsx ===\nexport default function Home() { return <main className="p-6"><h1>Smoke Shop</h1></main>; }\n\n=== FILE: app/login/page.tsx ===\n"use client";\nimport AuthShell from "@/components/AuthShell";\nexport default function Login() { return <AuthShell><p>hi</p></AuthShell>; }`,
      true
    );
    const backend = applyQualityBackend(
      `=== FILE: app/api/hello/route.ts ===\nimport { NextResponse } from "next/server";\nimport { db } from "@/lib/db";\nexport async function GET() { const n = await db.user.count(); return NextResponse.json({ n }); }`
    );
    const database = `generator client {\n  provider = "prisma-client-js"\n}\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\nmodel User {\n  id           String @id @default(cuid())\n  email        String @unique\n  name         String\n  passwordHash String\n  role         String @default("USER")\n}\n`;
    fs.rmSync(dir, { recursive: true, force: true });
    for (const f of assembleProject({ spec: "# Smoke Shop\n", qa: "qa", flow: "", frontend, backend, database }).files) {
      const t = path.join(dir, f.path);
      fs.mkdirSync(path.dirname(t), { recursive: true });
      fs.writeFileSync(t, f.content);
    }
    sh("npm install --no-audit --no-fund --ignore-scripts");
    sh("npx prisma generate");
  }, 300_000);

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("passes the type check", () => {
    expect(() => sh("npx tsc --noEmit")).not.toThrow();
  });

  it("builds for production", () => {
    const r = tryBuild();
    expect(r.out).toContain("Compiled successfully");
    expect(r.out).toMatch(/Route \(app\)/);
  }, 300_000);

  it("a type error FAILS the build (nothing is hidden any more)", () => {
    const page = path.join(dir, "app/page.tsx");
    const good = fs.readFileSync(page, "utf8");
    fs.writeFileSync(page, 'export default function Home() { const n: number = "oops"; return <main>{n}</main>; }\n');
    try {
      const r = tryBuild();
      expect(r.ok).toBe(false);
      expect(r.out).toMatch(/Type error: Type 'string' is not assignable to type 'number'/);
      expect(r.out).toContain("./app/page.tsx");
    } finally {
      fs.writeFileSync(page, good);
    }
  }, 300_000);
});
