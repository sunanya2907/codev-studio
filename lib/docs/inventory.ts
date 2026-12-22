// What a generated site really contains, read from its files by code (never from the AI's description): its pages, its API
// endpoints with who may call them, and its data tables. The documents (lib/docs) are built from this, so they cannot promise a
// page or an endpoint the code does not have. Pure: no Node-only imports.
import type { GenFile } from "@/lib/files";

export type Access = "public" | "signed-in" | "admin";

export type PageInfo = { route: string; file: string; access: Access; title: string | null; links: string[] };
export type ApiInfo = { route: string; file: string; method: string; access: Access; rateLimited: boolean; checksOrigin: boolean };
export type FieldInfo = { name: string; type: string; optional: boolean; list: boolean; id: boolean; unique: boolean; relation: string | null; foreignKey: boolean };
export type ModelInfo = { name: string; fields: FieldInfo[] };
export type EnumInfo = { name: string; values: string[] };
/** What the site's middleware.ts does for every request (lib/secure-scaffold.ts writes it), read from the file. */
export type Middleware = { present: boolean; privatePages: string[]; adminGate: boolean; crossSiteGuard: boolean; sizeLimit: boolean; headers: string[] };
export type Inventory = { pages: PageInfo[]; apis: ApiInfo[]; models: ModelInfo[]; enums: EnumInfo[]; roles: string[]; middleware: Middleware };

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** "app/(shop)/products/[id]/page.tsx" -> "/products/[id]"; "app/api/orders/route.ts" -> "/api/orders" */
export function routeOf(file: string, leaf: "page" | "route"): string | null {
  const m = new RegExp(`^app/(?:(.*)/)?${leaf}\\.(?:tsx|ts|jsx|js)$`).exec(file);
  if (!m) return null;
  const parts = (m[1] ?? "").split("/").filter((p) => p && !/^\(.*\)$/.test(p) && !p.startsWith("@") && !p.startsWith("_"));
  return "/" + parts.join("/");
}

/** The code of one exported handler: from its declaration to the next exported one. */
function handlerBodies(code: string): Map<string, string> {
  const marks: { method: string; at: number }[] = [];
  for (const m of code.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b|export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=/g)) {
    marks.push({ method: (m[1] ?? m[2]) as string, at: m.index ?? 0 });
  }
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const name of m[1].split(",").map((x) => x.trim().split(/\s+as\s+/).pop()!.trim())) {
      if ((METHODS as readonly string[]).includes(name) && !marks.some((x) => x.method === name)) marks.push({ method: name, at: m.index ?? 0 });
    }
  }
  marks.sort((a, b) => a.at - b.at);
  const out = new Map<string, string>();
  marks.forEach((m, i) => out.set(m.method, code.slice(m.at, marks[i + 1]?.at ?? code.length)));
  return out;
}

function apiAccess(body: string, whole: string): Access {
  if (/\brequireAdmin\s*\(/.test(body) || /role\s*(?:!==|===|!=|==)\s*["']ADMIN["']/.test(body)) return "admin";
  if (/\bgetCurrentUser\s*\(|\brequireUser\s*\(|\bgetSession\s*\(|\bauth\s*\(\s*\)/.test(body)) return "signed-in";
  // a shared guard defined in the file and used by the handler
  if (/\brequireAdmin\s*\(/.test(whole) && /\bguard\w*\s*\(|\bensureAdmin\s*\(/.test(body)) return "admin";
  return "public";
}

function pageAccess(route: string, code: string, mw: Middleware): Access {
  const under = (base: string) => route === base || route.startsWith(base + "/");
  if (route === "/admin/login") return "public";
  if (/\brequireAdmin\s*\(/.test(code) || (mw.adminGate && under("/admin"))) return "admin";
  if (mw.privatePages.some(under) || /redirect\(\s*["'`]\/login|router\.(?:push|replace)\(\s*["'`]\/login|\bgetCurrentUser\s*\(/.test(code)) return "signed-in";
  return "public";
}

export function readMiddleware(files: GenFile[]): Middleware {
  const code = files.find((f) => /^(?:src\/)?middleware\.(?:ts|js)$/.test(f.path))?.content ?? "";
  if (!code) return { present: false, privatePages: [], adminGate: false, crossSiteGuard: false, sizeLimit: false, headers: [] };
  const list = /PRIVATE_PAGES\s*=\s*\[([^\]]*)\]/.exec(code)?.[1] ?? "";
  return {
    present: true,
    privatePages: [...list.matchAll(/["'](\/[^"']*)["']/g)].map((m) => m[1]),
    adminGate: /startsWith\(\s*["']\/admin["']\s*\)/.test(code),
    crossSiteGuard: /Cross-site request blocked/.test(code),
    sizeLimit: /status:\s*413/.test(code),
    headers: [...code.matchAll(/headers\.set\(\s*["']([\w-]+)["']/g)].map((m) => m[1]),
  };
}

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const WEBHOOK = /^\/api\/(webhooks?|stripe|razorpay)(\/|$)/;

const titleOf = (code: string): string | null =>
  code.match(/title\s*:\s*["'`]([^"'`]{2,80})["'`]/)?.[1] ?? code.match(/<h1[^>]*>\s*([^<{]{2,80})\s*</)?.[1]?.trim() ?? null;

function linksOf(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/(?:href|router\.(?:push|replace)\()\s*=?\s*\{?\s*["'`](\/[A-Za-z0-9/_\-[\]]*)/g)) {
    const to = m[1].replace(/\/+$/, "") || "/";
    if (!to.startsWith("/api/") && !to.startsWith("/_next")) out.add(to);
  }
  return [...out].sort();
}

/** Prisma models, fields and enums (enough for documents and an ER diagram). */
export function parseSchema(schema: string): { models: ModelInfo[]; enums: EnumInfo[] } {
  const text = schema.replace(/\r\n/g, "\n");
  const models: ModelInfo[] = [];
  const enums: EnumInfo[] = [];
  for (const m of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const fields: FieldInfo[] = [];
    for (const line of m[2].split("\n")) {
      const f = /^\s*(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(line);
      if (!f || line.trim().startsWith("//") || line.trim().startsWith("@@")) continue;
      const attrs = f[5] ?? "";
      fields.push({ name: f[1], type: f[2], list: !!f[3], optional: !!f[4], id: /@id\b/.test(attrs), unique: /@unique\b/.test(attrs), relation: /@relation\(/.test(attrs) ? f[2] : null, foreignKey: false });
    }
    // fields named in @relation(fields: [...]) hold the other table's id
    for (const r of m[2].matchAll(/@relation\([^)]*fields:\s*\[([^\]]*)\]/g)) for (const n of r[1].split(",")) {
      const f = fields.find((x) => x.name === n.trim());
      if (f) f.foreignKey = true;
    }
    models.push({ name: m[1], fields });
  }
  for (const e of text.matchAll(/^enum\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    enums.push({ name: e[1], values: e[2].split("\n").map((l) => l.trim().split(/\s/)[0]).filter((v) => v && !v.startsWith("//") && !v.startsWith("@@")) });
  }
  // relation lists (Order[]) and object fields point to other models too
  const names = new Set(models.map((x) => x.name));
  for (const mo of models) for (const f of mo.fields) if (!f.relation && names.has(f.type)) f.relation = f.type;
  return { models, enums };
}

export function inventory(files: GenFile[]): Inventory {
  const mw = readMiddleware(files);
  const pages: PageInfo[] = [];
  const apis: ApiInfo[] = [];
  for (const f of files) {
    if (f.path.startsWith("app/api/")) {
      const route = routeOf(f.path, "route");
      if (!route) continue;
      for (const [method, body] of handlerBodies(f.content)) {
        const guarded = mw.crossSiteGuard && WRITES.has(method) && !WEBHOOK.test(route); // the middleware's same-site rule
        apis.push({ route, file: f.path, method, access: apiAccess(body, f.content), rateLimited: /\brateLimit\s*\(/.test(body), checksOrigin: guarded || /\bsameOrigin\s*\(/.test(body) });
      }
      continue;
    }
    const route = routeOf(f.path, "page");
    if (route) pages.push({ route, file: f.path, access: pageAccess(route, f.content, mw), title: titleOf(f.content), links: linksOf(f.content) });
  }
  const schema = files.find((f) => f.path === "prisma/schema.prisma")?.content ?? "";
  const { models, enums } = parseSchema(schema);
  const roleEnum = enums.find((e) => /^(Role|UserRole)$/.test(e.name));
  // the roles: the Role enum, or the text values the schema uses ("USER" / "ADMIN" defaults)
  const roles = roleEnum ? roleEnum.values : /["']ADMIN["']|\bADMIN\b/.test(schema) ? ["USER", "ADMIN"] : ["USER"];
  const byRoute = (a: { route: string }, b: { route: string }) => a.route.localeCompare(b.route);
  return {
    pages: pages.sort(byRoute),
    apis: apis.sort((a, b) => byRoute(a, b) || METHODS.indexOf(a.method as never) - METHODS.indexOf(b.method as never)),
    models,
    enums,
    roles,
    middleware: mw,
  };
}
