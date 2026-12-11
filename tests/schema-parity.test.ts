import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The studio supports PostgreSQL and MySQL: two schema files that must describe the SAME tables.
// (They had drifted: both variants were missing GatewayToken, so `npm run db:postgres` broke the app.)
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

function models(src: string) {
  const out: Record<string, Record<string, string>> = {};
  for (const m of src.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const fields: Record<string, string> = {};
    for (const line of m[2].split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("//") || t.startsWith("@@")) continue;
      const [name, type] = t.split(/\s+/);
      fields[name] = type;
    }
    out[m[1]] = fields;
  }
  return out;
}

describe("prisma schemas", () => {
  const active = models(read("prisma/schema.prisma"));
  const pg = models(read("prisma/schemas/postgres.prisma"));
  const my = models(read("prisma/schemas/mysql.prisma"));

  it("the active schema is the PostgreSQL one", () => {
    expect(read("prisma/schema.prisma")).toBe(read("prisma/schemas/postgres.prisma"));
  });

  it("MySQL has exactly the same models and fields as PostgreSQL", () => {
    expect(Object.keys(my).sort()).toEqual(Object.keys(pg).sort());
    for (const name of Object.keys(pg)) expect(my[name], name).toEqual(pg[name]);
  });

  it("includes the GatewayToken model the gateway code needs", () => {
    expect(active.GatewayToken).toBeTruthy();
    expect(my.GatewayToken).toBeTruthy();
  });
});
