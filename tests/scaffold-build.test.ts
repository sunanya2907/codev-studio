// Slow integration test (needs network, ~1 minute): a generated project must REALLY install, type-check and build.
// Off by default; CI runs it in its own job:   SMOKE_BUILD=1 npx vitest run tests/scaffold-build.test.ts
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assembleProject } from "@/lib/project";
import { applyQualityBackend, applyQualityFrontend } from "@/lib/quality";
import { appTabBarSource, applyAppMode, TAB_ICONS } from "@/lib/app-mode";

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
    // an App build (lib/app-mode.ts): the tab bar must compile too, and every icon it may use must exist in lucide-react
    const allIcons = appTabBarSource(TAB_ICONS.map((icon, i) => ({ href: `/x${i}`, label: "x", icon }))).replace("export default function AppTabBar", "export default function AllTabIcons");
    const frontend = applyAppMode(
      applyQualityFrontend(
        `=== FILE: app/page.tsx ===\nexport default function Home() { return <main className="p-6"><h1>Smoke Shop</h1></main>; }\n\n=== FILE: app/login/page.tsx ===\n"use client";\nimport AuthShell from "@/components/AuthShell";\nexport default function Login() { return <AuthShell><p>hi</p></AuthShell>; }\n\n=== FILE: app/orders/page.tsx ===\nexport default function Orders() { return <main>Orders</main>; }\n\n=== FILE: app/profile/page.tsx ===\nexport default function Profile() { return <main>Profile</main>; }\n\n=== FILE: components/AllTabIcons.tsx ===\n${allIcons}`,
        true
      )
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

  it("is an installable app: manifest, PNG icons, service worker, offline page, Google Play link", async () => {
    const port = 3900 + (process.pid % 90);
    const server = spawn(process.execPath, [path.join(dir, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port)], { cwd: dir, env: { ...env, ANDROID_PACKAGE_NAME: "", ANDROID_SHA256_FINGERPRINTS: "" }, stdio: "ignore" });
    try {
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 60; i++) {
        const ok = await fetch(base + "/manifest.webmanifest").then((r) => r.ok).catch(() => false);
        if (ok) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const manifest = await (await fetch(base + "/manifest.webmanifest")).json();
      expect(manifest).toMatchObject({ name: "Smoke Shop", display: "standalone", start_url: "/" });
      expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(["192x192", "512x512", "512x512"]);
      const PNG = [0x89, 0x50, 0x4e, 0x47];
      for (const [p, px] of [["/pwa-icon/192", 192], ["/pwa-icon/512", 512], ["/pwa-icon/maskable", 512], ["/apple-icon", 180]] as const) {
        const r = await fetch(base + p);
        expect(r.headers.get("content-type")).toBe("image/png");
        const b = Buffer.from(await r.arrayBuffer());
        expect([...b.subarray(0, 4)]).toEqual(PNG);
        expect(b.readUInt32BE(16)).toBe(px); // PNG width (IHDR)
      }
      expect((await fetch(base + "/sw.js")).ok).toBe(true);
      expect(await (await fetch(base + "/offline.html")).text()).toContain("You are offline");
      expect((await fetch(base + "/.well-known/assetlinks.json")).status).toBe(404); // off until the Play app's settings are set
      const html = await (await fetch(base + "/")).text();
      expect(html).toContain('rel="manifest"');
      expect(html).toContain('rel="apple-touch-icon"');
      // App build: the bottom tab bar is on the page (Home, Orders, Profile)
      expect(html).toContain('aria-label="Main"');
      expect(html).toContain('href="/orders"');
    } finally {
      server.kill();
    }
  }, 120_000);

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