// Other databases (lib/db-engines.ts): the schema of a generated site, with the integration blocks' models, converted for every
// database and VALIDATED BY PRISMA ITSELF (its schema engine runs as WebAssembly, so this needs no database and no download); the
// code options only some databases have; connection URLs. The type check of a whole converted site against the Prisma client of
// each database runs in tests/blocks-build.test.ts (npm run test:build).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyBlockSchema, BLOCKS } from "@/lib/blocks";
import { checkDbUrl, convertCode, convertProject, convertSchema, DB_ENGINES, ENGINE_INFO, type DbEngine } from "@/lib/db-engines";

// what the database agent writes (lib/agents.ts rules): enums, relations with onDelete, @db.Text, Json, @@unique, @@index
const SCHEMA = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum Role {
  USER
  ADMIN
}

enum OrderStatus {
  PENDING
  PAID
  SHIPPED
  CANCELLED
}

model User {
  id           String    @id @default(cuid())
  email        String    @unique
  name         String
  passwordHash String
  role         Role      @default(USER)
  blockedAt    DateTime?
  orders       Order[]
  reviews      Review[]
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
}

model Product {
  id          String      @id @default(cuid())
  slug        String      @unique
  name        String
  description String      @db.Text
  price       Int
  stock       Int         @default(0)
  imageUrl    String?
  attributes  Json?
  active      Boolean     @default(true)
  items       OrderItem[]
  reviews     Review[]
  createdAt   DateTime    @default(now())

  @@index([active, createdAt])
}

model Order {
  id        String      @id @default(cuid())
  userId    String
  user      User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  status    OrderStatus @default(PENDING)
  total     Int
  address   String
  items     OrderItem[]
  createdAt DateTime    @default(now())

  @@index([userId, createdAt])
}

model OrderItem {
  id        String  @id @default(cuid())
  orderId   String
  order     Order   @relation(fields: [orderId], references: [id], onDelete: Cascade)
  productId String
  product   Product @relation(fields: [productId], references: [id])
  quantity  Int
  unitPrice Int
}

model Review {
  id        String   @id @default(cuid())
  productId String
  product   Product  @relation(fields: [productId], references: [id], onDelete: Cascade)
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  rating    Int
  text      String
  createdAt DateTime @default(now())

  @@unique([userId, productId])
}

model SiteSetting {
  key   String @id
  value String @db.Text
}

model PageView {
  path  String @unique
  count Int    @default(0)
}
`;

const URLS: Record<DbEngine, string> = {
  postgresql: "postgresql://u:p@h:5432/d",
  mysql: "mysql://u:p@h:3306/d",
  sqlserver: "sqlserver://h:1433;database=d;user=u;password=p;encrypt=true",
  cockroachdb: "postgresql://u:p@h:26257/d",
  sqlite: "file:./data/site.db",
  mongodb: "mongodb+srv://u:p@c.example.net/d",
};

/** Prisma's own validation of a schema for a database (WebAssembly schema engine, offline). */
function prismaValidate(schema: string, engine: DbEngine): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-prisma-"));
  fs.writeFileSync(path.join(dir, "schema.prisma"), schema);
  try {
    // through node: node_modules/.bin/prisma is a shell script that Windows cannot start
    execFileSync(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), "validate", "--schema", path.join(dir, "schema.prisma")], {
      env: { ...process.env, DATABASE_URL: URLS[engine], PRISMA_HIDE_UPDATE_MESSAGE: "1" },
      stdio: "pipe",
      encoding: "utf8",
    });
    return "ok";
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string };
    return (String(x.stdout ?? "") + String(x.stderr ?? "")).replace(/\u001b\[[0-9;]*m/g, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const full = applyBlockSchema(SCHEMA, BLOCKS); // with Payment, Notification, Upload (Bytes) and User.googleId

describe("the schema of a generated site, converted for every database, passes Prisma's own validation", () => {
  it("the original is valid PostgreSQL (the test itself works)", () => {
    expect(prismaValidate(full, "postgresql")).toBe("ok");
    expect(prismaValidate(full.replace("Role      @default(USER)", "Rol @default(USER)"), "postgresql")).toMatch(/Rol/); // and catches errors
  });
  for (const engine of DB_ENGINES.filter((e) => e !== "postgresql")) {
    it(`${ENGINE_INFO[engine].name}: valid, nothing that cannot be converted`, () => {
      const c = convertSchema(full, engine);
      expect(c.problems).toEqual([]);
      expect(prismaValidate(c.schema, engine)).toBe("ok");
    });
  }
  it("without conversion the same schema is NOT valid on SQLite, SQL Server and MongoDB (the conversion is needed)", () => {
    for (const engine of ["sqlite", "sqlserver", "mongodb"] as DbEngine[]) {
      const naive = full.replace('provider = "postgresql"', `provider = "${engine}"`);
      // Prisma must really have run and refused it (an empty answer = Prisma did not start)
      expect(prismaValidate(naive, engine), engine).toMatch(/P1012/); // Prisma's own "schema validation" error code
    }
  });
});

describe("what the conversion does", () => {
  const get = (engine: DbEngine) => convertSchema(full, engine).schema;
  const field = (schema: string, model: string, name: string) => new RegExp(`^model ${model} \\{[\\s\\S]*?^\\s+${name}\\s+(.*)$`, "m").exec(schema)?.[1] ?? "";

  it("MySQL: free text becomes TEXT (VARCHAR(191) would cut it), keys and indexed columns stay short", () => {
    const s = get("mysql");
    expect(field(s, "Product", "description")).toMatch(/String\s+@db\.Text$/);
    expect(field(s, "Notification", "body")).toMatch(/@db\.Text/);
    expect(field(s, "Review", "text")).toMatch(/@db\.Text/);
    expect(field(s, "User", "email")).not.toMatch(/@db\.Text/); // @unique
    expect(field(s, "Order", "userId")).not.toMatch(/@db\.Text/); // relation + index
    expect(field(s, "Payment", "reference")).not.toMatch(/@db\.Text/); // @@index
    expect(s).toMatch(/^enum Role \{/m); // MySQL has enums
  });

  it("SQL Server and SQLite: enums become text with the same default value; Json becomes text", () => {
    for (const engine of ["sqlserver", "sqlite"] as DbEngine[]) {
      const s = get(engine);
      expect(s, engine).not.toMatch(/^enum /m);
      expect(field(s, "User", "role"), engine).toMatch(/^String\s+@default\("USER"\)/);
      expect(field(s, "Order", "status"), engine).toMatch(/^String\s+@default\("PENDING"\)/);
      expect(field(s, "Product", "attributes"), engine).toMatch(/^String\?/);
      expect(s, engine).toMatch(/one of USER, ADMIN/); // the allowed values are kept as a comment
    }
    expect(get("sqlserver")).toContain('relationMode = "prisma"'); // SQL Server refuses many cascade paths
    expect(field(get("sqlserver"), "Product", "description")).toMatch(/@db\.NVarChar\(Max\)/);
    expect(field(get("sqlite"), "Product", "description")).not.toMatch(/@db\./);
  });

  it("MongoDB: every id is stored in _id; CockroachDB: TEXT becomes STRING", () => {
    const m = get("mongodb");
    for (const model of ["User", "Product", "Order", "Payment", "Upload"]) expect(field(m, model, "id"), model).toMatch(/@map\("_id"\)/);
    expect(field(m, "SiteSetting", "key")).toMatch(/@id @map\("_id"\)/);
    expect(field(get("cockroachdb"), "Product", "description")).toMatch(/@db\.String$/);
    // a model keyed only by @unique gets an ObjectId (MongoDB needs exactly one @id)
    expect(field(m, "PageView", "id")).toBe('String @id @default(auto()) @map("_id") @db.ObjectId');
    expect(field(m, "PageView", "path")).toBe("String @unique");
  });

  it("what cannot be converted is named, not hidden", () => {
    expect(convertSchema(SCHEMA.replace("  stock       Int         @default(0)", "  tags String[]"), "mysql").problems).toEqual([expect.stringMatching(/Product\.tags is a list/)]);
    expect(convertSchema(SCHEMA.replace('id          String      @id @default(cuid())\n  slug', 'id          Int         @id @default(autoincrement())\n  slug'), "mongodb").problems).toEqual([expect.stringMatching(/Product\.id counts up by itself/)]);
    expect(convertSchema(SCHEMA, "postgresql")).toEqual({ schema: SCHEMA, problems: [] });
  });
});

describe("the code and the project", () => {
  const search = `const where = { OR: [{ name: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" as const } }] };
await db.tag.createMany({ data: rows, skipDuplicates: true });`;

  it("options only some databases have are removed where they cannot run", () => {
    expect(convertCode(search, "mysql")).toBe(`const where = { OR: [{ name: { contains: q } }, { description: { contains: q } }] };
await db.tag.createMany({ data: rows, skipDuplicates: true });`);
    expect(convertCode(search, "sqlite")).toBe(`const where = { OR: [{ name: { contains: q } }, { description: { contains: q } }] };
await db.tag.createMany({ data: rows });`);
    expect(convertCode(search, "mongodb")).toContain('mode: "insensitive"'); // MongoDB has it
    expect(convertCode(search, "cockroachdb")).toBe(search);
  });

  it("a project: schema, code, docker compose (no bundled PostgreSQL) and a README note; raw SQL is reported", () => {
    const files = [
      { path: "prisma/schema.prisma", content: full },
      { path: "app/api/products/route.ts", content: search },
      { path: "app/api/report/route.ts", content: "const rows = await db.$queryRaw`SELECT 1`;" },
      { path: "docker-compose.yml", content: "      DATABASE_URL: ${DATABASE_URL:-postgresql://app:app@db:5432/app}" },
      { path: "README.md", content: "# Shop" },
    ];
    const c = convertProject(files, "mysql");
    expect(c.changed).toEqual(["prisma/schema.prisma", "app/api/products/route.ts", "docker-compose.yml"]);
    expect(c.files.find((f) => f.path === "docker-compose.yml")!.content).toContain("DATABASE_URL: ${DATABASE_URL:?Set DATABASE_URL in .env}");
    expect(c.files.find((f) => f.path === "README.md")!.content).toMatch(/## Database: MySQL \/ MariaDB[\s\S]*tested on PostgreSQL/);
    expect(c.problems).toEqual([expect.stringMatching(/app\/api\/report\/route\.ts runs its own SQL/)]);
    expect(convertProject(files, "postgresql").files).toBe(files);
  });

  it("connection URLs are checked for the chosen database", () => {
    for (const engine of DB_ENGINES) expect(checkDbUrl(URLS[engine], engine), engine).toEqual({ url: URLS[engine] });
    expect(checkDbUrl("postgresql://u:p@h/d", "mysql")).toEqual({ error: expect.stringMatching(/starts with mysql:/) });
    expect(checkDbUrl("file:../../etc/passwd", "sqlite")).toHaveProperty("error");
    expect(checkDbUrl("mongodb://u:p@h/d", "mongodb")).toHaveProperty("url");
  });
});

describe("choosing the database when deploying", () => {
  it("Neon by default; a pasted URL of the chosen kind; SQLite only where the disk stays; private addresses only on the same server", async () => {
    const { databaseFrom, filesFor } = await import("@/lib/deploy/database-choice");
    expect(databaseFrom({}, { allowSqlite: false, allowPrivate: false })).toEqual({ database: { mode: "neon" }, engine: "postgresql" });
    expect(databaseFrom({ database: { mode: "url", engine: "mysql", url: URLS.mysql } }, { allowSqlite: false, allowPrivate: false })).toEqual({ database: { mode: "url", url: URLS.mysql }, engine: "mysql" });
    expect(databaseFrom({ database: { mode: "url", engine: "sqlite", url: URLS.sqlite } }, { allowSqlite: false, allowPrivate: false })).toEqual({ error: expect.stringMatching(/does not keep files/) });
    expect(databaseFrom({ database: { mode: "url", engine: "sqlite", url: URLS.sqlite } }, { allowSqlite: true, allowPrivate: true })).toMatchObject({ engine: "sqlite" });
    expect(databaseFrom({ database: { mode: "url", engine: "postgresql", url: "postgresql://u:p@localhost/d" } }, { allowSqlite: false, allowPrivate: false })).toHaveProperty("error");
    expect(databaseFrom({ database: { mode: "url", engine: "nosql-x", url: "postgresql://u:p@db.example.com/d" } }, { allowSqlite: false, allowPrivate: false })).toMatchObject({ engine: "postgresql" });
    const files = [{ path: "prisma/schema.prisma", content: full }, { path: "app/x/route.ts", content: "await db.$queryRaw`SELECT 1`" }];
    expect(filesFor(files, "postgresql")).toEqual({ files });
    expect(filesFor(files, "mysql")).toEqual({ error: expect.stringMatching(/cannot run on MySQL \/ MariaDB as it is: app\/x\/route\.ts runs its own SQL/) });
    expect("files" in filesFor(files.slice(0, 1), "mongodb")).toBe(true);
  });
});
