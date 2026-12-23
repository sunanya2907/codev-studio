// npm run early-check:prepare: installs, once per machine, the packages a generated site uses at their exact pinned versions
// (lib/scaffold.ts) into the early check's package cache (EARLY_CHECK_DIR, default ~/.build-core/early-check, about 300 MB), then
// proves the check works on a tiny project. After that the worker type-checks every new build in seconds before the full sandbox
// check (lib/build/early-check.ts). Run it again when the pinned versions change: the worker's log says so ("EARLY CHECK OFF: ...").
//
// It only writes into that folder (npm runs there, with --prefix, and without the studio's own npm settings or keys).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EARLY_CHECK_PACKAGES, earlyCheckDir, earlyCheckStatus, installEnv, typeCheckProject } from "@/lib/build/early-check";
import { assembleProject } from "@/lib/project";

async function main(): Promise<number> {
  const dir = earlyCheckDir(process.env);
  const studio = path.resolve(".");
  if (dir === studio || dir.startsWith(studio + path.sep + "node_modules")) {
    console.error(`EARLY_CHECK_DIR must not be the studio itself or its node_modules (${dir}).`);
    return 1;
  }
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { name: "build-core-early-check", private: true, description: "Package cache of the early type check (npm run early-check:prepare)", dependencies: EARLY_CHECK_PACKAGES };
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Installing ${Object.keys(EARLY_CHECK_PACKAGES).length} packages (the generated sites' exact versions) into ${dir} ...`);
  const isWin = process.platform === "win32";
  const npm = spawnSync(isWin ? "npm.cmd" : "npm", ["install", "--prefix", ".", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit", env: installEnv(process.env), shell: isWin });
  if (npm.status !== 0) {
    console.error(`npm install failed (exit ${npm.status ?? npm.error?.message}). Nothing in the studio was changed.`);
    return 1;
  }

  const status = earlyCheckStatus(process.env);
  if (!status.ready) {
    console.error(`The package cache is not usable: ${status.reason}`);
    return 1;
  }
  // a tiny project, with one deliberate type error: the check must find exactly that one
  const project = assembleProject({
    spec: "# Early check test",
    qa: "",
    frontend: `=== FILE: app/page.tsx ===\nexport default function Home() {\n  const n: number = "not a number";\n  return <main>{n}</main>;\n}\n`,
    backend: `=== FILE: app/api/users/route.ts ===\nimport { NextResponse } from "next/server";\nimport { db } from "@/lib/db";\nexport async function GET() {\n  return NextResponse.json(await db.user.findMany({ select: { id: true, email: true } }));\n}\n`,
    database: `generator client {\n  provider = "prisma-client-js"\n}\n\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n\nmodel User {\n  id           String @id @default(cuid())\n  email        String @unique\n  name         String\n  passwordHash String\n  role         String @default("USER")\n}\n`,
  });
  const t0 = Date.now();
  const result = await typeCheckProject(project.files, { dir, env: process.env });
  const seconds = Math.round((Date.now() - t0) / 1000);
  if (!result) {
    console.error(`The test check could not run (after ${seconds}s). The worker will leave the early check off; the full check still runs.`);
    return 1;
  }
  const expected = result.errors.length === 1 && result.errors[0].file === "app/page.tsx" && result.errors[0].code === "TS2322";
  if (!expected) {
    console.error(`The test check found something unexpected (after ${seconds}s):\n${result.errors.map((e) => `  ${e.file}:${e.line} ${e.code} ${e.message}`).join("\n") || "  no errors"}`);
    return 1;
  }
  console.log(`Early check ready in ${dir}: the test project was checked in ${seconds}s and its one error was found. Restart npm run worker to use it.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
