// Which database a deploy uses, checked, and the project converted for it (lib/db-engines.ts). Pure: tested in tests/db-engines.test.ts.
import { checkPostgresUrl } from "@/lib/deploy/catalog";
import { checkDbUrl, convertProject, ENGINE_INFO, isDbEngine, type DbEngine } from "@/lib/db-engines";

/**
 * The database the person chose: a new Neon PostgreSQL, or their own URL of any supported database (lib/db-engines.ts). SQLite only
 * where the site has a disk that stays (a VPS or a Node.js panel on one server).
 */
export function databaseFrom(body: Record<string, unknown>, opts: { allowSqlite: boolean; allowPrivate: boolean }): { database: { mode: "neon" } | { mode: "url"; url: string }; engine: DbEngine } | { error: string } {
  const d = body.database as { mode?: unknown; url?: unknown; engine?: unknown } | undefined;
  if (d?.mode !== "url") return { database: { mode: "neon" }, engine: "postgresql" };
  const engine: DbEngine = isDbEngine(d.engine) ? d.engine : "postgresql";
  if (engine === "sqlite" && !opts.allowSqlite) return { error: "SQLite keeps the data in a file on the server's disk, and this host does not keep files between restarts. Use another database, or a VPS." };
  if (engine === "postgresql") {
    const checked = checkPostgresUrl(d.url, { allowPrivate: opts.allowPrivate });
    return "error" in checked ? checked : { database: { mode: "url", url: checked.url }, engine };
  }
  const checked = checkDbUrl(d.url, engine);
  return "error" in checked ? checked : { database: { mode: "url", url: checked.url }, engine };
}

/** The project for the chosen database; refused when something in it cannot work there. */
export function filesFor<T extends { path: string; content: string }>(files: T[], engine: DbEngine): { files: T[] } | { error: string } {
  if (engine === "postgresql") return { files };
  const c = convertProject(files, engine);
  if (c.problems.length) return { error: `This site cannot run on ${ENGINE_INFO[engine].name} as it is: ${c.problems.join(" ")} Use PostgreSQL, or change the site first.` };
  return { files: c.files as T[] };
}
