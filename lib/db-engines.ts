// Every database a generated website can use (Phase 3). The AI always writes the site for PostgreSQL, and the build is verified on
// PostgreSQL; for another database the Prisma schema and the few database-specific query options are converted BY CODE, here, and
// the result is checked by Prisma itself (tests/db-engines.test.ts validates every converted schema and type-checks the site's code
// against the Prisma client generated for that database).
//
//   postgresql   as written (Neon, Supabase, AWS RDS, Azure, DigitalOcean, Railway, Render, own server ...)
//   mysql        MySQL / MariaDB / PlanetScale / TiDB: long text columns become TEXT (MySQL's default VARCHAR(191) is too short)
//   sqlserver    SQL Server / Azure SQL: NVARCHAR(MAX) text, no enums (text with the same values), relations checked by Prisma
//                (SQL Server refuses many cascade paths)
//   cockroachdb  CockroachDB: STRING columns
//   sqlite       one file on the server's disk: only for a VPS / own server (serverless hosts lose the file); no enums, no Json
//   mongodb      MongoDB / Atlas: ids stored in _id, no SQL-only types; needs a replica set for transactions (Atlas has one)
// Pure: no Node-only imports (the browser uses it for the deploy window).
import type { GenFile } from "@/lib/files";

export type DbEngine = "postgresql" | "mysql" | "sqlserver" | "cockroachdb" | "sqlite" | "mongodb";
export const DB_ENGINES: readonly DbEngine[] = ["postgresql", "mysql", "sqlserver", "cockroachdb", "sqlite", "mongodb"];
export const isDbEngine = (x: unknown): x is DbEngine => typeof x === "string" && (DB_ENGINES as readonly string[]).includes(x);

export const ENGINE_INFO: Record<DbEngine, { name: string; schemes: string[]; example: string; serverless: boolean; note: string }> = {
  postgresql: { name: "PostgreSQL", schemes: ["postgresql:", "postgres:"], example: "postgresql://user:password@host:5432/dbname", serverless: true, note: "" },
  mysql: { name: "MySQL / MariaDB", schemes: ["mysql:"], example: "mysql://user:password@host:3306/dbname", serverless: true, note: "Long texts are stored as TEXT columns." },
  sqlserver: { name: "SQL Server / Azure SQL", schemes: ["sqlserver:"], example: "sqlserver://host:1433;database=dbname;user=user;password=password;encrypt=true", serverless: true, note: "Fixed lists (enums) are stored as text; relations are checked by the app, not by SQL Server." },
  cockroachdb: { name: "CockroachDB", schemes: ["postgresql:", "postgres:"], example: "postgresql://user:password@host:26257/dbname?sslmode=verify-full", serverless: true, note: "" },
  sqlite: { name: "SQLite (a file on the server)", schemes: ["file:"], example: "file:./data/site.db", serverless: false, note: "Only on a VPS or your own server: serverless hosts lose the file. Fixed lists and JSON are stored as text." },
  mongodb: { name: "MongoDB / Atlas", schemes: ["mongodb:", "mongodb+srv:"], example: "mongodb+srv://user:password@cluster.mongodb.net/dbname", serverless: true, note: "Needs a replica set for transactions (every Atlas cluster has one)." },
};

export type Conversion = { files: GenFile[]; changed: string[]; problems: string[] };

// ------------------------------------------------------------------------------------------------------------- the schema
type Field = { name: string; type: string; optional: boolean; list: boolean; attrs: string; line: number };

const SCALARS = new Set(["String", "Int", "BigInt", "Float", "Decimal", "Boolean", "DateTime", "Json", "Bytes"]);
const FIELD_RE = /^(\s*)(\w+)(\s+)(\w+)(\[\])?(\?)?(.*)$/;

/** Changes the database of a Prisma schema. Returns the new schema and what could not be converted (problems). */
export function convertSchema(schema: string, engine: DbEngine): { schema: string; problems: string[] } {
  const problems: string[] = [];
  if (engine === "postgresql") return { schema, problems };
  const lines = schema.replace(/\r\n/g, "\n").split("\n");
  const enums = new Set([...schema.matchAll(/^enum\s+(\w+)\s*\{/gm)].map((m) => m[1]));
  const enumValues = new Map<string, string[]>();
  for (const m of schema.matchAll(/^enum\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) enumValues.set(m[1], m[2].split("\n").map((l) => l.trim().split(/\s/)[0]).filter((v) => v && !v.startsWith("//") && !v.startsWith("@@")));
  const noEnums = engine === "sqlite" || engine === "sqlserver";
  const noJson = engine === "sqlite" || engine === "sqlserver";

  const out: string[] = [];
  let block: { kind: "model" | "enum" | "datasource" | "other"; name: string; start: number; fields: Field[]; indexed: Set<string>; hasCompositeId?: boolean } | null = null;

  const finishModel = () => {
    if (!block || block.kind !== "model") return;
    for (const f of block.fields) {
      const keyed = block.indexed.has(f.name) || /@id\b|@unique\b/.test(f.attrs);
      let type = f.type;
      let attrs = f.attrs;
      // types the database does not have
      if (noEnums && enums.has(type)) {
        type = "String";
        attrs = attrs.replace(/@default\((\w+)\)/, (_m, v: string) => `@default("${v}")`);
      }
      if (noJson && type === "Json") type = "String";
      const scalar = SCALARS.has(f.type) || enums.has(f.type); // Order[] is a relation, not a stored list
      if (f.list && scalar && (engine === "sqlite" || engine === "sqlserver" || engine === "mysql")) problems.push(`${block.name}.${f.name} is a list (${f.type}[]), which ${ENGINE_INFO[engine].name} cannot store.`);
      if (engine === "mongodb" && /@default\(autoincrement\(\)\)/.test(attrs)) problems.push(`${block.name}.${f.name} counts up by itself (autoincrement), which MongoDB cannot do.`);
      if ((engine === "sqlite" || engine === "sqlserver") && /@default\(dbgenerated/.test(attrs)) problems.push(`${block.name}.${f.name} has a database-made default that ${ENGINE_INFO[engine].name} may not run.`);
      // native column types: rebuilt for the target database
      const wasText = /@db\.(?:Text|Citext)\b/.test(attrs);
      attrs = attrs.replace(/\s*@db\.\w+(?:\([^)]*\))?/g, "");
      if (type === "String" && !f.list) {
        if (engine === "mysql" && !keyed) attrs += " @db.Text";
        if (engine === "sqlserver") attrs += keyed ? " @db.NVarChar(450)" : " @db.NVarChar(Max)";
        if (engine === "cockroachdb" && wasText) attrs += " @db.String";
      }
      if (engine === "mongodb" && /@id\b/.test(attrs) && !/@map\("_id"\)/.test(attrs)) attrs += ' @map("_id")';
      out[f.line] = lines[f.line].replace(FIELD_RE, (_m, ind: string, name: string, sp: string) => `${ind}${name}${sp}${type}${f.list ? "[]" : ""}${f.optional ? "?" : ""}${attrs.replace(/\s+$/, "")}`);
    }
    // MongoDB needs exactly one @id field: a model keyed only by @unique (e.g. SiteSetting.key) gets its own ObjectId
    if (engine === "mongodb" && block.fields.length && !block.fields.some((f) => /@id\b/.test(f.attrs)) && !block.hasCompositeId) {
      const name = block.fields.some((f) => f.name === "id") ? "mongoId" : "id";
      out[block.start] = lines[block.start] + `\n  ${name} String @id @default(auto()) @map("_id") @db.ObjectId`;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    out[i] = line;
    const open = /^(model|enum|datasource|generator|view|type)\s+(\w+)\s*\{/.exec(line);
    if (open) {
      block = { kind: open[1] === "model" ? "model" : open[1] === "enum" ? "enum" : open[1] === "datasource" ? "datasource" : "other", name: open[2], start: i, fields: [], indexed: new Set() };
      if (block.kind === "enum" && noEnums) out[i] = `// ${open[2]}: one of ${(enumValues.get(open[2]) ?? []).join(", ")} (stored as text: ${ENGINE_INFO[engine].name} has no enums)\n// enum ${open[2]} {`;
      continue;
    }
    if (/^\}/.test(line) && block) {
      if (block.kind === "enum" && noEnums) out[i] = "// }";
      if (block.kind === "datasource" && (engine === "sqlserver" || engine === "mongodb")) out[i] = `  relationMode = "prisma"\n}`;
      finishModel();
      block = null;
      continue;
    }
    if (!block) continue;
    if (block.kind === "enum" && noEnums) {
      out[i] = line.trim() ? "//" + line : line;
      continue;
    }
    if (block.kind === "datasource") {
      out[i] = line.replace(/^(\s*provider\s*=\s*)"[^"]*"/, `$1"${engine}"`);
      if (/^\s*(relationMode|directUrl|extensions|schemas)\s*=/.test(line) && (engine !== "cockroachdb" || /extensions|schemas/.test(line))) out[i] = "// " + line.trim() + "  (not used by " + ENGINE_INFO[engine].name + ")";
      continue;
    }
    if (block.kind !== "model") continue;
    const t = line.trim();
    if (!t || t.startsWith("//")) continue;
    if (t.startsWith("@@")) {
      for (const m of t.matchAll(/@@(?:index|unique|id)\(\s*(?:fields:\s*)?\[([^\]]*)\]/g)) for (const n of m[1].split(",")) block.indexed.add(n.trim().replace(/\(.*$/, ""));
      if (/^@@id\(/.test(t)) block.hasCompositeId = true;
      if (engine === "mongodb" && /^@@id\(/.test(t)) problems.push(`${block.name} has a combined id (@@id), which MongoDB cannot use.`);
      if (/@@(?:index|unique)\([^)]*(?:type:\s*\w+|ops:)/.test(t)) out[i] = line.replace(/,\s*(?:type|ops):\s*[\w.()]+/g, ""); // index kinds only PostgreSQL has
      continue;
    }
    const m = FIELD_RE.exec(line);
    if (!m) continue;
    const field: Field = { name: m[2], type: m[4], list: !!m[5], optional: !!m[6], attrs: m[7], line: i };
    for (const r of field.attrs.matchAll(/fields:\s*\[([^\]]*)\]/g)) for (const n of r[1].split(",")) block.indexed.add(n.trim());
    block.fields.push(field);
  }
  const converted = out.join("\n");
  // MongoDB keeps relations by id without database checks; Prisma wants @db.ObjectId only for ObjectId ids, and cuid() ids are text
  return { schema: converted, problems: [...new Set(problems)] };
}

// ---------------------------------------------------------------------------------------------------------------- the code
/** Removes "key: value" from an object literal, with the comma before it (or after it when it is the first entry). */
function dropOption(code: string, option: string): string {
  return code.replace(new RegExp(String.raw`,\s*` + option, "g"), "").replace(new RegExp(option + String.raw`\s*,\s*`, "g"), "").replace(new RegExp(String.raw`\{\s*` + option + String.raw`\s*\}`, "g"), "{}");
}

/** Query options only some databases have, removed where the target cannot run them. */
export function convertCode(code: string, engine: DbEngine): string {
  let c = code;
  // case-insensitive search: only PostgreSQL, CockroachDB and MongoDB have the option (MySQL, SQL Server and SQLite compare
  // without case by default, so the search works the same without it)
  if (engine === "mysql" || engine === "sqlserver" || engine === "sqlite") c = dropOption(c, String.raw`mode:\s*["']insensitive["'](?:\s+as\s+const)?`);
  // createMany({ skipDuplicates }): not on SQL Server, SQLite or MongoDB
  if (engine === "sqlserver" || engine === "sqlite" || engine === "mongodb") c = dropOption(c, String.raw`skipDuplicates:\s*(?:true|false)`);
  return c;
}

/** Things in the code no conversion can make work on that database (shown before deploying). */
export function codeProblems(files: GenFile[], engine: DbEngine): string[] {
  if (engine === "postgresql" || engine === "cockroachdb") return [];
  const out: string[] = [];
  for (const f of files) {
    if (!/\.(ts|tsx)$/.test(f.path)) continue;
    if (/\$(queryRaw|executeRaw)/.test(f.content)) out.push(`${f.path} runs its own SQL ($queryRaw / $executeRaw), written for PostgreSQL.`);
  }
  return out;
}

/** The project's files for another database: the schema and the code converted, a note in the README. */
export function convertProject(files: GenFile[], engine: DbEngine): Conversion {
  if (engine === "postgresql") return { files, changed: [], problems: [] };
  const changed: string[] = [];
  const problems: string[] = [];
  const out = files.map((f) => {
    if (f.path === "prisma/schema.prisma") {
      const s = convertSchema(f.content, engine);
      problems.push(...s.problems);
      if (s.schema !== f.content) changed.push(f.path);
      return { ...f, content: s.schema };
    }
    if (/\.(ts|tsx|mjs|js)$/.test(f.path)) {
      const c = convertCode(f.content, engine);
      if (c !== f.content) changed.push(f.path);
      return { ...f, content: c };
    }
    if (f.path === "docker-compose.yml") {
      // the bundled PostgreSQL is not used with another database: the site reads DATABASE_URL from .env
      changed.push(f.path);
      return { ...f, content: f.content.replace(/DATABASE_URL: \$\{DATABASE_URL:-[^}]*\}/, "DATABASE_URL: ${DATABASE_URL:?Set DATABASE_URL in .env}") };
    }
    return f;
  });
  problems.push(...codeProblems(out, engine));
  const note = `\n\n## Database: ${ENGINE_INFO[engine].name}\n\nThis copy of the site was converted by Build_Core from PostgreSQL to ${ENGINE_INFO[engine].name}: the Prisma schema (prisma/schema.prisma) and ${changed.length - 1 > 0 ? changed.length - 1 + " code file(s)" : "no code files"}. ${ENGINE_INFO[engine].note} The original build was tested on PostgreSQL; this conversion was checked by Prisma (schema validation and type check).\n`;
  const withNote = out.map((f) => (f.path === "README.md" ? { ...f, content: f.content.trimEnd() + note } : f));
  return { files: withNote, changed, problems: [...new Set(problems)] };
}

/** A connection URL for this database: right scheme (and for SQLite a file path). */
export function checkDbUrl(raw: unknown, engine: DbEngine): { url: string } | { error: string } {
  const s = typeof raw === "string" ? raw.trim() : "";
  const info = ENGINE_INFO[engine];
  if (!s) return { error: "Paste the database connection URL." };
  if (s.length > 2000 || /\s/.test(s)) return { error: "The connection URL has spaces or is too long." };
  if (!info.schemes.some((p) => s.toLowerCase().startsWith(p))) return { error: `A ${info.name} URL starts with ${info.schemes.join(" or ")} (for example ${info.example}).` };
  if (engine === "sqlite" && !/^file:(\.{0,2}\/)?[\w./-]+\.db$/.test(s)) return { error: "An SQLite URL is a file path ending in .db, like file:./data/site.db" };
  return { url: s };
}
