// LOCAL harness: runs the real journey tester (sandbox/journeys.mjs) against the reference shop and its flawed variants, each
// built as a real Next.js production app on a real PostgreSQL database, on a machine where Prisma's native engine cannot be
// downloaded. Only the database DRIVER is swapped: lib/db.ts uses Prisma's WebAssembly engine (shipped inside @prisma/client)
// through @prisma/adapter-pg, and the tables are created from the project's own schema.prisma. Every route, the session and
// security helpers, the middleware and `next build` / `next start` are the project as generated.
// The production path is the sandbox image (native engine, `prisma db push`, the scaffold's seed): CI job "sandbox-image".
//
//   JOURNEY_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
//   node --conditions=react-server --import tsx scripts/journey-local.ts prepare
//   ... scripts/journey-local.ts run shop shop-idor ...          (prints one JSON line per variant)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { shopProject, type ShopVariant } from "./shop-project";
import { parsePrismaSchema, runJourneys, journeyVerdict } from "../sandbox/journeys.mjs";
import { psqlRunner } from "../sandbox/runner.mjs";

type Field = { name: string; type: string; list: boolean; optional: boolean; id: boolean; unique: boolean; autoincrement: boolean; isRelation: boolean; dbName: string; relationFields: string[] | null; relationRefs: string[] | null; attrs: string };
type Model = { name: string; dbName: string; fields: Field[]; idFields: string[]; uniques: string[][] };

const ROOT = process.env.JOURNEY_WORKDIR || "/home/claude/.bc-runs";
const BASE = path.join(ROOT, "base");
const ADMIN_URL = process.env.JOURNEY_DATABASE_URL || "";
const STUB = path.join(ROOT, "stub-engine");

type Env = Record<string, string>;
const withEnv = (env: Env) => ({ ...process.env, ...env }) as NodeJS.ProcessEnv;
const sh = (cmd: string, args: string[], cwd: string, env: Env = {}, timeout = 600_000) => {
  const r = spawnSync(cmd, args, { cwd, env: withEnv(env), encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}):\n${(r.stdout + r.stderr).slice(-3000)}`);
  return r.stdout;
};
const stubEnv = (): Env => {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(STUB + ".so.node", "");
  fs.writeFileSync(STUB, "");
  fs.chmodSync(STUB, 0o755);
  return { PRISMA_QUERY_ENGINE_LIBRARY: STUB + ".so.node", PRISMA_SCHEMA_ENGINE_BINARY: STUB, PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING: "1", DATABASE_URL: "postgresql://x" };
};
const write = (dir: string, files: { path: string; content: string }[]) => {
  for (const f of files) {
    const p = path.join(dir, f.path);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f.content);
  }
};

// ---------------------------------------------------------------- tables from schema.prisma (what `prisma db push` would do)
const PG: Record<string, string> = { String: "text", Int: "integer", BigInt: "bigint", Float: "double precision", Decimal: "decimal(65,30)", Boolean: "boolean", DateTime: "timestamp(3)", Json: "jsonb", Bytes: "bytea" };
export function ddl(schemaText: string): string[] {
  const { models, enums } = parsePrismaSchema(schemaText) as { models: Record<string, Model>; enums: Record<string, string[]> };
  const q = (s: string) => `"${s}"`;
  const out: string[] = [];
  for (const [name, values] of Object.entries(enums)) out.push(`CREATE TYPE ${q(name)} AS ENUM (${values.map((v) => `'${v}'`).join(", ")})`);
  const fks: string[] = [];
  for (const m of Object.values(models)) {
    const cols: string[] = [];
    for (const f of m.fields) {
      if (f.isRelation) {
        if (f.relationFields && f.relationRefs) {
          const target = models[f.type];
          const col = (model: Model, n: string) => model.fields.find((x) => x.name === n)?.dbName ?? n;
          const onDelete = /onDelete:\s*(\w+)/.exec(f.attrs)?.[1] ?? (f.optional ? "SetNull" : "Restrict");
          const action = { Cascade: "CASCADE", SetNull: "SET NULL", Restrict: "RESTRICT", NoAction: "NO ACTION", SetDefault: "SET DEFAULT" }[onDelete] ?? "RESTRICT";
          fks.push(`ALTER TABLE ${q(m.dbName)} ADD FOREIGN KEY (${f.relationFields.map((n) => q(col(m, n))).join(", ")}) REFERENCES ${q(target.dbName)} (${f.relationRefs.map((n) => q(col(target, n))).join(", ")}) ON DELETE ${action} ON UPDATE CASCADE`);
        }
        continue;
      }
      let type = f.autoincrement ? (f.type === "BigInt" ? "bigserial" : "serial") : enums[f.type] ? q(f.type) : PG[f.type];
      if (!type) throw new Error(`unsupported type ${f.type}`);
      if (f.list) type += "[]";
      let def = "";
      const d = /@default\((.*)\)\s*(?:@|$)/.exec(f.attrs + " @")?.[1]?.trim();
      if (d && !f.autoincrement) {
        if (/^now\(\)$/.test(d)) def = " DEFAULT CURRENT_TIMESTAMP";
        else if (/^"/.test(d)) def = ` DEFAULT '${d.slice(1, -1).replace(/'/g, "''")}'`;
        else if (/^(true|false|-?\d+(\.\d+)?)$/.test(d)) def = ` DEFAULT ${d}`;
        else if (enums[f.type]?.includes(d)) def = ` DEFAULT '${d}'`;
      }
      cols.push(`${q(f.dbName)} ${type}${f.optional ? "" : " NOT NULL"}${def}`);
      if (f.unique) out.push(`__UNIQUE__CREATE UNIQUE INDEX ON ${q(m.dbName)} (${q(f.dbName)})`);
    }
    const ids = m.idFields.map((n) => q(m.fields.find((x) => x.name === n)!.dbName));
    out.push(`CREATE TABLE ${q(m.dbName)} (${cols.join(", ")}, PRIMARY KEY (${ids.join(", ")}))`);
    for (const u of m.uniques) out.push(`__UNIQUE__CREATE UNIQUE INDEX ON ${q(m.dbName)} (${u.map((n) => q(m.fields.find((x) => x.name === n)!.dbName)).join(", ")})`);
  }
  const uniques = out.filter((s) => s.startsWith("__UNIQUE__")).map((s) => s.slice(10));
  return [...out.filter((s) => !s.startsWith("__UNIQUE__")), ...uniques, ...fks];
}

const LOCAL_DB = `// LOCAL TEST HARNESS ONLY (scripts/journey-local.ts): Prisma's WebAssembly engine through the pg driver adapter.
// @ts-nocheck
import type { PrismaClient as Client } from "@prisma/client";
import { PrismaClient } from "@prisma/client/wasm";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
const g = globalThis as unknown as { __db?: Client };
export const db: Client = g.__db ?? new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 })) });
g.__db = db;
`;
const LOADER = `import fs from "node:fs";
const mod = await WebAssembly.compile(fs.readFileSync(new URL("./query_engine_bg.wasm", import.meta.url)));
export default Promise.resolve({ default: mod });
`;

// ---------------------------------------------------------------- prepare: one shared install for every variant
export function prepare() {
  const files = shopProject("shop").files;
  fs.mkdirSync(BASE, { recursive: true });
  write(BASE, files.filter((f) => f.path === "package.json" || f.path === "prisma/schema.prisma"));
  const env = stubEnv();
  sh("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error"], BASE, env);
  sh("npm", ["install", "--no-save", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error", "@prisma/adapter-pg@5.22.0", "pg@8.13.1"], BASE, env);
  const schema = fs.readFileSync(path.join(BASE, "prisma/schema.prisma"), "utf8").replace(/provider\s*=\s*"prisma-client-js"/, 'provider = "prisma-client-js"\n  previewFeatures = ["driverAdapters"]');
  fs.writeFileSync(path.join(BASE, "prisma/wasm.prisma"), schema);
  sh("npx", ["--no-install", "prisma", "generate", "--schema", "prisma/wasm.prisma"], BASE, env);
  fs.writeFileSync(path.join(BASE, "node_modules/.prisma/client/wasm-worker-loader.mjs"), LOADER);
  return BASE;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------- run one variant
export async function runVariant(variant: ShopVariant, opts: { keepDb?: boolean } = {}) {
  if (!ADMIN_URL) throw new Error("Set JOURNEY_DATABASE_URL to a PostgreSQL server where databases can be created.");
  const t0 = Date.now();
  const project = shopProject(variant);
  const dir = path.join(ROOT, variant);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  write(dir, project.files);
  fs.symlinkSync(path.join(BASE, "node_modules"), path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "lib/db.ts"), LOCAL_DB);

  // database
  const dbName = `j_${variant.replace(/-/g, "_")}_${randomBytes(3).toString("hex")}`;
  const adminSql = psqlRunner(ADMIN_URL, process.env);
  await adminSql(`SELECT 1 AS ok`);
  sh("psql", ["-X", "-q", "-d", ADMIN_URL, "-c", `CREATE DATABASE ${dbName}`], ROOT);
  const url = ADMIN_URL.replace(/\/[^/?]+(\?.*)?$/, `/${dbName}`);
  const schemaText = project.files.find((f) => f.path === "prisma/schema.prisma")!.content;
  for (const stmt of ddl(schemaText)) sh("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", url, "-c", stmt], ROOT);

  // seed: the admin account, exactly like the scaffold's seed (bcrypt, role ADMIN)
  const adminPassword = "Verify-" + randomBytes(6).toString("hex");
  const bcrypt = (await import(path.join(BASE, "node_modules/bcryptjs/index.js"))).default as { hash: (p: string, r: number) => Promise<string> };
  const hash = await bcrypt.hash(adminPassword, 12);
  const sql = psqlRunner(url, process.env);
  await sql(`INSERT INTO "User" (id, email, name, "passwordHash", role, "updatedAt") VALUES ('admin0001', 'admin@example.com', 'Admin', '${hash}', 'ADMIN', now()) RETURNING id`);

  const env: Env = { NODE_ENV: "production", DATABASE_URL: url, SESSION_SECRET: randomBytes(24).toString("hex"), ADMIN_EMAIL: "admin@example.com", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_APP_URL: "http://localhost:3000" };
  const tb = Date.now();
  sh("npx", ["--no-install", "next", "build"], dir, env, 600_000);
  const buildMs = Date.now() - tb;

  const port = await freePort();
  const server = spawn("npx", ["--no-install", "next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: dir, env: withEnv({ ...env, PORT: String(port) }), detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout!.on("data", (d) => (log = (log + d).slice(-30_000)));
  server.stderr!.on("data", (d) => (log = (log + d).slice(-30_000)));
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(base + "/api/settings")).status) break;
      } catch {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const tj = Date.now();
    if (process.env.JOURNEY_MODE === "project") {
      // what the site's owner runs: the project's own "npm run test:journeys" (tests/run-journeys.mjs + the shipped tests/journeys.mjs)
      const r = spawnSync("npm", ["run", "--silent", "test:journeys"], { cwd: dir, encoding: "utf8", timeout: 300_000, env: withEnv({ BASE_URL: base, ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: adminPassword, DATABASE_URL: url }) });
      const out = (r.stdout || "") + (r.stderr || "");
      const failingLines = out.split(/\r?\n/).filter((l) => /^FAIL/.test(l));
      const skipLines = out.split(/\r?\n/).filter((l) => /^skip/.test(l));
      return { variant, buildMs, journeyMs: Date.now() - tj, totalMs: Date.now() - t0, failing: failingLines, warnings: [] as string[], skipped: skipLines, passed: Number(/(\d+) passed/.exec(out)?.[1] ?? 0), results: [] as unknown[], serverErrors: [] as string[], project: { exitCode: r.status, summary: out.trim().split(/\r?\n/).pop() } };
    }
    const { journeys, attacks } = await runJourneys({ base, files: project.files, admin: { email: "admin@example.com", password: adminPassword }, sql });
    const all = [...journeys, ...attacks];
    const verdict = journeyVerdict(all);
    return {
      variant,
      buildMs,
      journeyMs: Date.now() - tj,
      totalMs: Date.now() - t0,
      failing: verdict.failing.map((j: { id: string }) => j.id),
      warnings: verdict.warnings.map((j: { id: string }) => j.id),
      skipped: all.filter((j) => j.status === "skip").map((j) => `${j.id}: ${j.evidence}`),
      passed: verdict.passed,
      results: all,
      serverErrors: log.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(-15),
    };
  } finally {
    try {
      process.kill(-server.pid!, "SIGKILL");
    } catch {
      /* gone */
    }
    if (!opts.keepDb) spawnSync("psql", ["-X", "-q", "-d", ADMIN_URL, "-c", `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`]);
  }
}

if (process.argv[1]?.endsWith("journey-local.ts")) {
  const [cmd, ...rest] = process.argv.slice(2);
  (async () => {
    if (cmd === "prepare") console.log("prepared", prepare());
    else if (cmd === "run") {
      for (const v of rest as ShopVariant[]) {
        const r = await runVariant(v);
        console.log(JSON.stringify({ ...r, results: undefined }));
        if (process.env.JOURNEY_OUT) fs.writeFileSync(path.join(process.env.JOURNEY_OUT, `${v}.json`), JSON.stringify(r, null, 2));
      }
    } else console.log("Usage: journey-local.ts prepare | run <variant...>");
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
