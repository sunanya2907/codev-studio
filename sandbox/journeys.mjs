// User journeys and logged-in attacks: real HTTP requests, as real users, against the generated site while it runs in the
// sandbox with its temporary PostgreSQL database. Plain JavaScript with no dependencies (it ships in the sandbox image).
//
// Why: compiling proves nothing about behaviour. A site can build and still not let anyone register, keep users logged in
// after "logout", let one customer read another customer's order, or charge whatever price the browser sends.
//
// What the journeys rely on (all of it is BINDING for every build, see lib/agents.ts and lib/quality.ts):
//   - the fixed auth endpoints (/api/auth/register, login, admin-login, logout, me, forgot-password, reset-password, /api/profile)
//   - the platform's session cookie and helpers (hashToken = sha-256 hex, so a reset token can be planted in the database)
//   - the build's own contract (SRS section 6) for request bodies, and its own prisma/schema.prisma for test data
// Every check returns { id, title, severity, status: "pass"|"fail"|"skip", route?, evidence? } (the same shape as a probe).
// "skip" = it could not judge (route missing, rate limited, no database): never a false pass, and never a false failure.

import { createHash, randomBytes } from "node:crypto";

// ---------------------------------------------------------------- the project's schema (ground truth for test data)

/** A small prisma schema reader: models, fields, relations and enums. Enough to insert valid rows. */
export function parsePrismaSchema(text) {
  const models = {};
  const enums = {};
  const blocks = [...String(text || "").matchAll(/^\s*(model|enum)\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)];
  for (const [, kind, name, body] of blocks) {
    const lines = body.split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, "").trim()).filter(Boolean);
    if (kind === "enum") {
      enums[name] = lines.filter((l) => /^\w+/.test(l) && !l.startsWith("@@")).map((l) => l.split(/\s+/)[0]);
      continue;
    }
    const model = { name, dbName: name, fields: [], idFields: [], uniques: [] };
    for (const l of lines) {
      if (l.startsWith("@@")) {
        const map = /^@@map\(\s*"([^"]+)"/.exec(l);
        if (map) model.dbName = map[1];
        const id = /^@@id\(\s*\[([^\]]+)\]/.exec(l);
        if (id) model.idFields = id[1].split(",").map((s) => s.trim());
        const uq = /^@@unique\(\s*\[([^\]]+)\]/.exec(l);
        if (uq) model.uniques.push(uq[1].split(",").map((s) => s.trim()));
        continue;
      }
      const m = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(l);
      if (!m) continue;
      const [, fname, type, list, optional, attrs] = m;
      const rel = /@relation\(([^)]*)\)/.exec(attrs);
      const relFields = rel && /fields:\s*\[([^\]]+)\]/.exec(rel[1]);
      const relRefs = rel && /references:\s*\[([^\]]+)\]/.exec(rel[1]);
      model.fields.push({
        name: fname,
        type,
        list: !!list,
        optional: !!optional,
        id: /@id\b/.test(attrs),
        unique: /@unique\b/.test(attrs),
        defaulted: /@default\(/.test(attrs),
        autoincrement: /@default\(\s*autoincrement\(\)/.test(attrs),
        updatedAt: /@updatedAt\b/.test(attrs),
        dbName: (/@map\(\s*"([^"]+)"/.exec(attrs) || [])[1] || fname,
        relationFields: relFields ? relFields[1].split(",").map((s) => s.trim()) : null,
        relationRefs: relRefs ? relRefs[1].split(",").map((s) => s.trim()) : null,
        attrs,
      });
      if (/@id\b/.test(attrs)) model.idFields = [fname];
    }
    models[name] = model;
  }
  // a field whose type is another model is a relation, not a column
  for (const model of Object.values(models)) for (const f of model.fields) f.isRelation = !!models[f.type];
  return { models, enums };
}

const SCALARS = new Set(["String", "Int", "BigInt", "Float", "Decimal", "Boolean", "DateTime", "Json", "Bytes"]);

/** Finds a model by one of several likely names (case-insensitive). */
export function findModel(schema, names) {
  const all = Object.values(schema.models);
  for (const n of names) {
    const hit = all.find((m) => m.name.toLowerCase() === n.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

export const fieldOf = (model, names) => {
  if (!model) return null;
  for (const n of names) {
    const f = model.fields.find((x) => !x.isRelation && x.name.toLowerCase() === n.toLowerCase());
    if (f) return f;
  }
  return null;
};

// ---------------------------------------------------------------- the contract (SRS section 6): request bodies

const normPath = (p) =>
  String(p || "")
    .replace(/[`*]/g, "")
    .trim()
    .split("?")[0]
    .replace(/\/:(\w+)/g, "/[$1]")
    .replace(/\/\{(\w+)\}/g, "/[$1]")
    .replace(/\[[^\]]*\]/g, "[]")
    .replace(/\/+$/, "")
    .toLowerCase();

/** Reads a loose JSON-ish shape such as `{ items: [{ productId, qty }], shipping: { name, pincode } }` into keys. */
export function parseShape(text) {
  const toks = String(text || "")
    .replace(/`/g, "")
    .match(/"[^"]*"|'[^']*'|[A-Za-z_][\w.]*\??|-?\d+(?:\.\d+)?|[{}[\]:,]/g);
  if (!toks) return null;
  const start = toks.indexOf("{");
  if (start < 0) return null;
  const unq = (t) => t.replace(/^["']|["']$/g, "").replace(/\?$/, "");
  const isKey = (t) => /^[A-Za-z_]\w*$/.test(unq(t));
  const skipBalanced = (i) => {
    const open = toks[i];
    const close = open === "{" ? "}" : "]";
    let d = 0;
    for (; i < toks.length; i++) {
      if (toks[i] === open) d++;
      else if (toks[i] === close && --d === 0) return i + 1;
    }
    return i;
  };
  function obj(i) {
    const out = {};
    i++; // past "{"
    while (i < toks.length && toks[i] !== "}") {
      const t = toks[i];
      if (t === "," || t === ":") {
        i++;
        continue;
      }
      if (t === "{" || t === "[") {
        i = skipBalanced(i);
        continue;
      }
      if (!isKey(t)) {
        i++;
        continue;
      }
      const key = unq(t);
      i++;
      if (toks[i] !== ":") {
        out[key] = { hint: "" }; // shorthand { email, password }
        continue;
      }
      i++;
      if (toks[i] === "{") {
        const [v, j] = obj(i);
        out[key] = v;
        i = j;
      } else if (toks[i] === "[") {
        if (toks[i + 1] === "{") {
          const [v] = obj(i + 1);
          out[key] = [v];
        } else out[key] = [{ hint: toks[i + 1] && isKey(toks[i + 1]) ? unq(toks[i + 1]) : "" }];
        i = skipBalanced(i);
      } else {
        const hint = [];
        while (i < toks.length && toks[i] !== "," && toks[i] !== "}") {
          if (toks[i] === "{" || toks[i] === "[") {
            i = skipBalanced(i);
            continue;
          }
          hint.push(unq(toks[i]));
          i++;
        }
        out[key] = { hint: hint.join(" ") };
      }
    }
    return [out, i + 1];
  }
  const [shape] = obj(start);
  return Object.keys(shape).length ? shape : null;
}

/**
 * A "|" inside a cell's JSON (\`"orderType": "PICKUP"|"DELIVERY"\`) is also the table's column separator: the cells are joined again
 * while a { or [ (or a \`) is still open, so the request body is read whole. A real Sunrise Bakery build (Dec 2026) failed "place an
 * order" because the body ended after orderType and recipientName, recipientPhone ... were never sent.
 */
export function joinSplitCells(parts) {
  const open = (s) => {
    let depth = 0;
    for (const ch of s) {
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
    }
    return depth > 0 || (s.split("`").length - 1) % 2 === 1;
  };
  const out = [];
  for (const part of parts) {
    if (out.length && open(out[out.length - 1])) out[out.length - 1] += "|" + part;
    else out.push(part);
  }
  return out;
}

/** The request body shape the contract gives for METHOD PATH, or null. */
export function contractShape(spec, method, path) {
  const text = String(spec || "");
  const from = /^#{1,3}\s*6[.\s]/m.exec(text);
  if (!from) return null;
  const rest = text.slice(from.index);
  const to = /^#{1,3}\s*7[.\s]/m.exec(rest.slice(3));
  const section = to ? rest.slice(0, to.index + 3) : rest;
  const want = normPath(path);
  const lines = section.split(/\r?\n/);
  let header = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) {
      header = null;
      continue;
    }
    const cells = joinSplitCells(line.replace(/^\||\|$/g, "").split("|")).map((c) => c.trim());
    if (/^\|?\s*:?-{2,}/.test(lines[i + 1]?.trim().replace(/^\|/, "") || "")) {
      header = cells.map((c) => c.toLowerCase());
      continue;
    }
    if (cells.every((c) => /^:?-*:?$/.test(c))) continue;
    let methodIdx = cells.findIndex((c) => c.replace(/[`*]/g, "").trim().toUpperCase() === method);
    let pathIdx = cells.findIndex((c) => normPath(c) === want);
    if (pathIdx < 0) {
      // "POST /api/orders" in one cell
      const both = cells.findIndex((c) => {
        const m = /^\s*`?\s*(GET|POST|PUT|PATCH|DELETE)\s+(\S+)/i.exec(c.replace(/[`*]/g, ""));
        return m && m[1].toUpperCase() === method && normPath(m[2]) === want;
      });
      if (both >= 0) methodIdx = pathIdx = both;
    }
    if (methodIdx < 0 || pathIdx < 0) continue;
    const reqCol = header ? header.findIndex((h) => /request|body|input/.test(h)) : -1;
    // the header's request column first; rows that do not line up with their header (mixed table styles) fall back to the cells after the path
    const aligned = reqCol >= 0 && header && header.length === cells.length;
    const candidates = aligned ? [cells[reqCol]] : [...(reqCol >= 0 ? [cells[reqCol]] : []), ...cells.slice(pathIdx + 1)];
    for (const c of candidates) {
      if (c && c.includes("{")) {
        const shape = parseShape(c);
        if (shape) return shape;
      }
    }
    return null;
  }
  return null;
}

/** A GSTIN with a correct check character (state 29 = Karnataka, the state of the address below). */
const GSTIN_FOR_JOURNEYS = "29ABCPE1234F1Z7";

/** The value the tester sends when it knows nothing better for a field (a site may rightly refuse it). */
export const PLACEHOLDER = "Journey test value";

const TYPE_WORDS = new Set(["ID", "UUID", "CUID", "ISO", "URL", "URI", "JSON", "INR", "USD", "UTC", "HTML", "PDF", "OTP", "UPI", "GST", "GSTIN", "PAN", "SKU", "API"]);

/** Allowed values written in a contract hint, e.g. `"PICKUP" | "DELIVERY"` (read as "PICKUP DELIVERY"); null when it is not a list. */
export function hintChoices(hint) {
  const words = String(hint || "").split(/[\s|,/]+/).filter(Boolean);
  if (words.length < 2 || !words.every((w) => /^[A-Z][A-Z0-9_]*$/.test(w) && !TYPE_WORDS.has(w))) return null;
  return words;
}

/**
 * Field name (lower case) -> the enum values the project's schema allows, e.g. fulfillmentType -> ["PICKUP", "DELIVERY"]. A field
 * typed with an enum, and also the enum's own name (a body field is often named after its enum).
 */
export function enumChoices(schema) {
  const out = {};
  for (const model of Object.values(schema?.models || {}))
    for (const f of model.fields) {
      const values = schema.enums?.[f.type];
      if (values?.length && !out[f.name.toLowerCase()]) out[f.name.toLowerCase()] = values;
    }
  for (const [name, values] of Object.entries(schema?.enums || {})) {
    const k = name.toLowerCase();
    if (values.length && !out[k]) out[k] = values;
  }
  return out;
}

/** A realistic value for a field, chosen by its name (and type hint). */
export function valueFor(key, hint, ctx) {
  if (ctx.overrides && key in ctx.overrides) return ctx.overrides[key];
  const k = key.toLowerCase();
  const h = String(hint || "").toLowerCase();
  // a field with a fixed list of values (the contract's hint first, then the schema's enum) gets the first allowed value
  if (!/email|password|token/.test(k) && k !== "productid") {
    const choices = hintChoices(hint) ?? ctx.enums?.[k];
    if (choices?.length) return choices[0];
  }
  if (k === "email" || k.endsWith("email")) return ctx.email;
  if (k.includes("password")) return /current|old/.test(k) ? ctx.oldPassword ?? ctx.password : ctx.password;
  if (k === "token" || k.endsWith("token")) return ctx.token;
  if (k === "productid") return ctx.productId;
  if (k === "qty" || k === "quantity") return ctx.qty ?? 1;
  if (k === "firstname") return "Journey";
  if (k === "lastname") return "Tester";
  if (k === "name" || k === "fullname" || k === "displayname" || k === "username") return ctx.name;
  if (/gstin|gstno|gstnumber/.test(k)) return GSTIN_FOR_JOURNEYS; // a valid GSTIN (Karnataka), check character included
  if (/^(pan|panno|pannumber)$/.test(k)) return "ABCPE1234F";
  if (/^(vpa|upi|upiid)$/.test(k) || k.endsWith("vpa")) return "customer@upi";
  if (/phone|mobile/.test(k)) return "9876543210";
  if (/pincode|zip|postal|postcode/.test(k)) return "560001";
  if (k === "city") return "Bengaluru";
  if (k === "state" || k === "region") return "Karnataka";
  if (k === "country") return "India";
  if (/line2|address2/.test(k)) return "Second floor";
  if (/line1|address|street/.test(k)) return "12 MG Road";
  if (/url|image|avatar|photo|logo/.test(k)) return "https://example.com/journey.png";
  if (/date|birth|dob/.test(k) || /date/.test(h)) return "2000-01-01";
  // the contract's own example value: "isFeatured": false, "gstRate": 0, "fee": 0, "notes": null
  if (/^(true|false)$/.test(h)) return h === "true";
  if (/^-?\d+(\.\d+)?$/.test(h)) return Number(h);
  if (h === "null") return null;
  if (/\b(number|int|integer|float|decimal)\b/.test(h)) return 1;
  if (/\bbool(ean)?\b/.test(h)) return true;
  return PLACEHOLDER;
}

const ENUM_V3 = /Invalid enum value\. Expected ((?:'[^']*'\s*\|?\s*)+), received '([^']*)'/;
const ENUM_V4 = /expected one of ((?:"[^"]*"\s*\|?\s*)+)/i;

/** Every place in a body where the tester's PLACEHOLDER was sent, as key paths. */
export function placeholderPaths(v, path = []) {
  if (v === PLACEHOLDER) return [path];
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) => placeholderPaths(x, [...path, k]));
}

const setPath = (obj, path, value) => {
  const copy = structuredClone(obj);
  let o = copy;
  for (const k of path.slice(0, -1)) o = o[k];
  o[path[path.length - 1]] = value;
  return copy;
};

/**
 * When a site refuses one of the tester's made-up values with Zod's enum message ("Invalid enum value. Expected 'PICKUP' |
 * 'DELIVERY', received 'Journey test value'"), the body again with an allowed value in that place; otherwise null. Only the
 * tester's own PLACEHOLDER is ever replaced, so an attack's deliberate values (role: "ADMIN", price: 1 ...) are never changed.
 */
export function enumRetryBody(responseText, body) {
  const raw = String(responseText || "");
  const text = raw.replace(/\\"/g, '"'); // the message inside a JSON answer has its quotes escaped
  const spots = placeholderPaths(body);
  if (!spots.length) return null;
  const v3 = ENUM_V3.exec(text);
  if (v3) {
    if (v3[2] !== PLACEHOLDER) return null;
    const allowed = [...v3[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
    // Zod reports the first bad field; its path (when the site returns the issues) says which one
    const issuePath = findDeep(safeJson(raw), (o) => Array.isArray(o.path) && /enum|invalid_value/i.test(String(o.code ?? "")))?.path;
    const spot = (issuePath && spots.find((p) => p.join(".") === issuePath.join("."))) || spots[0];
    return allowed.length ? setPath(body, spot, allowed[0]) : null;
  }
  const v4 = ENUM_V4.exec(text);
  if (v4) {
    const allowed = [...v4[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    return allowed.length ? setPath(body, spots[0], allowed[0]) : null;
  }
  return null;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const ITEM_KEYS = /^(items|lines|products|cart|orderitems)$/i;

/** Fills a contract shape with values. */
export function fillShape(shape, ctx) {
  const out = {};
  for (const [key, v] of Object.entries(shape || {})) {
    if (Array.isArray(v)) {
      const inner = v[0] && !("hint" in v[0] && Object.keys(v[0]).length === 1) ? v[0] : null;
      if (ITEM_KEYS.test(key)) out[key] = ctx.items ?? [inner ? fillShape(inner, ctx) : { productId: ctx.productId, qty: ctx.qty ?? 1 }];
      else out[key] = inner ? [fillShape(inner, ctx)] : [];
    } else if (v && typeof v === "object" && !("hint" in v && Object.keys(v).length === 1)) out[key] = fillShape(v, ctx);
    else out[key] = valueFor(key, v?.hint, ctx);
  }
  return out;
}

// ---------------------------------------------------------------- routes of the project

function routeTable(files) {
  const routes = new Map(); // normalised template -> { template, methods, file }
  for (const f of files) {
    const m = /^app\/(api\/.*?)\/?route\.(ts|js)$/.exec(f.path);
    if (!m) continue;
    const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
    const template = "/" + segs.join("/");
    const methods = new Set();
    for (const x of f.content.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) methods.add(x[1]);
    for (const x of f.content.matchAll(/export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) methods.add(x[1]);
    routes.set(normPath(template), { template, methods, file: f.path });
  }
  return {
    has: (path, method) => !!routes.get(normPath(path))?.methods.has(method),
    get: (path) => routes.get(normPath(path)) || null,
    /** "/api/orders/[]" style lookup with the real segment name, e.g. "/api/orders/[orderId]". */
    template: (path) => routes.get(normPath(path))?.template ?? path,
  };
}

// ---------------------------------------------------------------- small helpers

const ok2 = (s) => s >= 200 && s < 300;
const rand = () => randomBytes(4).toString("hex");
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const short = (v, n = 220) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s && s.length > n ? s.slice(0, n) + "..." : s ?? "";
};
export const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
export const lit = (v) => (v === null || v === undefined ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);

/** First object (depth-first) for which pred is true. */
export function findDeep(v, pred, depth = 0) {
  if (!v || typeof v !== "object" || depth > 6) return null;
  if (!Array.isArray(v) && pred(v)) return v;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const hit = findDeep(x, pred, depth + 1);
    if (hit) return hit;
  }
  return null;
}
const mentionsId = (json, id) => !!id && JSON.stringify(json ?? "").includes(`"${id}"`);
const errText = (r) => (r.json && (r.json.error || r.json.message) ? String(r.json.error || r.json.message) : short(r.text, 160));
const describe = (method, path, r) => `${method} ${path} -> ${r.status || "no response"}${r.status && !ok2(r.status) ? ` (${errText(r)})` : ""}`;

/** Cookie jar of one simulated browser. */
class Actor {
  constructor(label, email, password) {
    this.label = label;
    this.email = email;
    this.password = password;
    this.cookies = new Map();
    this.id = null;
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  take(headers) {
    const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : (headers.get("set-cookie") || "").split(/,(?=\s*[^;,=\s]+=)/);
    for (const raw of list) {
      if (!raw) continue;
      const [pair, ...attrs] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const a = attrs.join(";").toLowerCase();
      const expired = /max-age=0\b/.test(a) || /max-age=-/.test(a) || (/expires=([^;]+)/.test(a) && Date.parse(/expires=([^;]+)/.exec(a)[1]) < Date.now());
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  get signedIn() {
    return this.cookies.size > 0;
  }
}

// ---------------------------------------------------------------- the journeys

/**
 * @param {{ base: string, files: {path:string, content:string}[], admin?: {email:string, password:string}|null,
 *           sql?: ((query: string) => Promise<any[]>)|null, fetchImpl?: typeof fetch, timeoutMs?: number }} opts
 * @returns {Promise<{ journeys: object[], attacks: object[] }>}
 */
export async function runJourneys({ base, files, admin = null, sql = null, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const journeys = [];
  const attacks = [];
  const R = routeTable(files);
  const spec = files.find((f) => f.path === "SRS.md")?.content ?? "";
  const schema = parsePrismaSchema(files.find((f) => f.path === "prisma/schema.prisma")?.content ?? "");
  const insertRow = rowInserter(schema, sql);
  const enums = enumChoices(schema);
  const J = (id, title, severity, status, extra = {}) => journeys.push({ id, title, severity, status, ...extra });
  // attacks join the security probes (the gate blocks on them); group "journey" tells them apart from the anonymous probes
  const A = (id, title, severity, status, extra = {}) => attacks.push({ id, title, severity, status, group: "journey", ...extra });

  /** One request; a body the site refused only because of the tester's own made-up enum value is sent again, fixed (up to 3 times). */
  async function http(actor, method, path, body) {
    let r = await send(actor, method, path, body);
    for (let i = 0; i < 3 && r.status === 400 && body !== undefined; i++) {
      const fixed = enumRetryBody(r.text, body);
      if (!fixed) break;
      body = fixed;
      r = await send(actor, method, path, body);
    }
    return { ...r, sent: body };
  }

  async function send(actor, method, path, body) {
    const headers = { Origin: base, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (actor?.signedIn) headers.Cookie = actor.header();
    try {
      const res = await fetchImpl(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      actor?.take(res.headers);
      const text = (await res.text().catch(() => "")).slice(0, 200_000);
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      return { status: res.status, json, text };
    } catch (e) {
      return { status: 0, json: null, text: String(e?.message || e) };
    }
  }

  /** Body for METHOD PATH: the contract's shape filled with ctx values, or the fallback. */
  const bodyFor = (method, path, ctx, fallback) => {
    const shape = contractShape(spec, method, path);
    return { body: shape ? fillShape(shape, { enums, ...ctx }) : fallback, fromContract: !!shape };
  };
  /**
   * The site refused (400) a value the tester had to make up, and its message names that field: the tester cannot judge the
   * journey (a "skip", never a false failure that sends the Fixer after correct code). The fields, or null.
   */
  const refusedMadeUp = (r) => {
    if (r.status !== 400 || r.sent === undefined) return null;
    const spots = placeholderPaths(r.sent);
    if (!spots.length) return null;
    const msg = `${errText(r)} ${r.text}`.toLowerCase();
    const named = spots.filter((p) => msg.includes(String(p[p.length - 1]).toLowerCase()) || msg.includes(PLACEHOLDER.toLowerCase()));
    return named.length ? named.map((p) => p.join(".")) : null;
  };
  const limited = (r) => r.status === 429;
  const crashed = (r) => r.status >= 500 || r.status === 0;

  // ---- users
  const pw = () => `Jr-${rand()}${rand()}-Aa1!`;
  const userA = new Actor("user A", `journey-a-${rand()}@example.com`, pw());
  const userB = new Actor("user B", `journey-b-${rand()}@example.com`, pw());
  const adminActor = admin ? new Actor("admin", admin.email, admin.password) : null;

  async function register(actor, extra = {}) {
    const { body } = bodyFor("POST", "/api/auth/register", { email: actor.email, password: actor.password, name: `Journey ${actor.label}` }, { name: `Journey ${actor.label}`, email: actor.email, password: actor.password });
    return http(actor, "POST", "/api/auth/register", { ...body, ...extra });
  }
  async function login(actor, path = "/api/auth/login", password = actor.password) {
    actor.cookies.clear();
    const { body } = bodyFor("POST", path, { email: actor.email, password }, { email: actor.email, password });
    return http(actor, "POST", path, body);
  }
  async function me(actor) {
    const r = await http(actor, "GET", "/api/auth/me");
    const user = findDeep(r.json, (o) => typeof o.email === "string" && o.email.toLowerCase() === actor.email.toLowerCase());
    if (user?.id) actor.id = String(user.id);
    return { r, user };
  }
  async function demote(email) {
    const User = findModel(schema, ["User"]);
    const emailF = fieldOf(User, ["email"]);
    const roleF = fieldOf(User, ["role"]);
    if (!sql || !User || !emailF || !roleF) return;
    const value = schema.enums[roleF.type] ? `${lit("USER")}::${ident(roleF.type)}` : lit("USER");
    await sql(`UPDATE ${ident(User.dbName)} SET ${ident(roleF.dbName)} = ${value} WHERE lower(${ident(emailF.dbName)}) = lower(${lit(email)}) RETURNING 1 AS ok`);
  }
  async function roleInDb(email) {
    const User = findModel(schema, ["User"]);
    const emailF = fieldOf(User, ["email"]);
    const roleF = fieldOf(User, ["role"]);
    if (!sql || !User || !emailF || !roleF) return undefined;
    const rows = await sql(`SELECT ${ident(roleF.dbName)}::text AS role FROM ${ident(User.dbName)} WHERE lower(${ident(emailF.dbName)}) = lower(${lit(email)})`);
    return rows[0]?.role;
  }

  const hasAuth = R.has("/api/auth/register", "POST") && R.has("/api/auth/login", "POST");
  if (!hasAuth) {
    J("auth", "Visitors can register and log in", "high", "fail", { route: "/api/auth/register", evidence: "The project has no POST /api/auth/register or POST /api/auth/login route, which every build must have." });
    return { journeys, attacks };
  }

  // ---- 1. register (user A), and the session that comes with it
  let r = await register(userA);
  if (limited(r)) {
    J("register", "A visitor can register", "high", "skip", { route: "/api/auth/register", evidence: "rate limited (429) before the journey could run" });
    return { journeys, attacks };
  }
  if (!ok2(r.status)) {
    J("register", "A visitor can register", "high", "fail", { route: "/api/auth/register", evidence: `${describe("POST", "/api/auth/register", r)}. A new visitor with a valid name, email and strong password could not create an account.` });
    return { journeys, attacks }; // nothing else can be tested without a user
  }
  J("register", "A visitor can register", "high", "pass", { route: "/api/auth/register" });
  if (JSON.stringify(r.json ?? "").includes("passwordHash")) A("register-leak", "Registration does not return the password hash", "high", "fail", { route: "/api/auth/register", evidence: "The register response contains passwordHash." });
  if (!userA.signedIn) J("register-session", "Registering also signs the visitor in", "medium", "fail", { route: "/api/auth/register", evidence: "No session cookie after a successful registration (use setSessionCookie(res, user.id))." });

  // ---- 2. me
  if (!R.has("/api/auth/me", "GET")) J("me", "The site knows who is signed in (GET /api/auth/me)", "high", "fail", { route: "/api/auth/me", evidence: "The project has no GET /api/auth/me route." });
  else {
    if (!userA.signedIn) await login(userA);
    const { r: mr, user } = await me(userA);
    if (crashed(mr) || !user) J("me", "The site knows who is signed in (GET /api/auth/me)", "high", "fail", { route: "/api/auth/me", evidence: `${describe("GET", "/api/auth/me", mr)} for a signed-in user; the response does not contain that user's email.` });
    else J("me", "The site knows who is signed in (GET /api/auth/me)", "high", "pass", { route: "/api/auth/me" });
    if (JSON.stringify(mr.json ?? "").includes("passwordHash")) A("me-leak", "GET /api/auth/me does not return the password hash", "high", "fail", { route: "/api/auth/me", evidence: "The response contains passwordHash." });
    const anon = await http(null, "GET", "/api/auth/me");
    const anonUser = findDeep(anon.json, (o) => typeof o.email === "string" && o.email.toLowerCase() === userA.email.toLowerCase());
    J("me-anonymous", "A visitor without a session is not signed in", "high", anonUser || crashed(anon) ? "fail" : "pass", { route: "/api/auth/me", evidence: anonUser ? "GET /api/auth/me without a cookie returned user A." : crashed(anon) ? `${describe("GET", "/api/auth/me", anon)} without a cookie (it must answer 401 or { user: null }, not crash).` : undefined });
  }

  // ---- 3. duplicate and weak registrations
  {
    const dup = new Actor("duplicate", userA.email, pw());
    const d = await register(dup);
    if (limited(d)) J("register-duplicate", "The same email cannot register twice", "high", "skip", { route: "/api/auth/register", evidence: "rate limited" });
    else J("register-duplicate", "The same email cannot register twice", "high", ok2(d.status) || crashed(d) ? "fail" : "pass", { route: "/api/auth/register", evidence: ok2(d.status) ? "A second registration with an existing email succeeded." : crashed(d) ? `${describe("POST", "/api/auth/register", d)}: a duplicate email must be a clear 409/400 error, not a crash.` : undefined });
    const weak = new Actor("weak", `journey-w-${rand()}@example.com`, "123");
    const w = await register(weak);
    if (!limited(w)) J("register-weak", "Weak passwords are rejected", "medium", ok2(w.status) ? "fail" : crashed(w) ? "fail" : "pass", { route: "/api/auth/register", evidence: ok2(w.status) ? 'The password "123" was accepted (use passwordProblem()).' : crashed(w) ? describe("POST", "/api/auth/register", w) : undefined });
  }

  // ---- 4. logout
  if (R.has("/api/auth/logout", "POST")) {
    if (!userA.signedIn) await login(userA);
    const lo = await http(userA, "POST", "/api/auth/logout");
    const after = R.has("/api/auth/me", "GET") ? await me(userA) : null;
    const stillIn = after ? !!after.user : userA.signedIn;
    J("logout", "Log out really signs the user out", "high", !ok2(lo.status) || stillIn ? "fail" : "pass", { route: "/api/auth/logout", evidence: !ok2(lo.status) ? describe("POST", "/api/auth/logout", lo) : stillIn ? "After POST /api/auth/logout the browser is still signed in (the session cookie was not cleared: use clearSessionCookie(res))." : undefined });
  } else J("logout", "Log out really signs the user out", "high", "fail", { route: "/api/auth/logout", evidence: "The project has no POST /api/auth/logout route." });

  // ---- 5. login
  r = await login(userA);
  let aIn = ok2(r.status) && userA.signedIn;
  if (limited(r)) J("login", "A registered user can log in", "high", "skip", { route: "/api/auth/login", evidence: "rate limited" });
  else J("login", "A registered user can log in", "high", aIn ? "pass" : "fail", { route: "/api/auth/login", evidence: aIn ? undefined : `${describe("POST", "/api/auth/login", r)} with the correct email and password${ok2(r.status) ? " (no session cookie was set: use setSessionCookie)" : ""}.` });
  if (aIn && R.has("/api/auth/me", "GET")) await me(userA);
  {
    const wrong = new Actor("wrong", userA.email, userA.password + "x");
    const w = await login(wrong);
    if (!limited(w)) A("login-wrong-password", "A wrong password never signs in", "critical", ok2(w.status) && wrong.signedIn ? "fail" : "pass", { route: "/api/auth/login", evidence: ok2(w.status) && wrong.signedIn ? "POST /api/auth/login with a wrong password created a session." : undefined });
  }

  // ---- 6. user B (for the attacks below)
  r = await register(userB);
  let bIn = ok2(r.status);
  if (bIn && !userB.signedIn) bIn = ok2((await login(userB)).status) && userB.signedIn;
  if (bIn && R.has("/api/auth/me", "GET")) await me(userB);

  // ---- 7. admin login and the admin boundary
  const adminProbePath = ["/api/admin/users", "/api/admin/stats", "/api/admin/orders", "/api/admin/products"].find((p) => R.has(p, "GET"));
  let adminIn = false;
  if (R.has("/api/auth/admin-login", "POST")) {
    if (adminActor) {
      const al = await login(adminActor, "/api/auth/admin-login");
      adminIn = ok2(al.status) && adminActor.signedIn;
      if (limited(al)) J("admin-login", "The administrator can log in at /admin/login", "high", "skip", { route: "/api/auth/admin-login", evidence: "rate limited" });
      else J("admin-login", "The administrator can log in at /admin/login", "high", adminIn ? "pass" : "fail", { route: "/api/auth/admin-login", evidence: adminIn ? undefined : `${describe("POST", "/api/auth/admin-login", al)} with the seeded ADMIN_EMAIL / ADMIN_PASSWORD account.` });
    } else J("admin-login", "The administrator can log in at /admin/login", "high", "skip", { route: "/api/auth/admin-login", evidence: "no seeded admin account" });
    if (aIn) {
      const probe = new Actor("user A (admin login)", userA.email, userA.password);
      const al = await login(probe, "/api/auth/admin-login");
      if (!limited(al)) A("admin-login-user", "A normal user cannot sign in as administrator", "critical", ok2(al.status) && probe.signedIn ? "fail" : "pass", { route: "/api/auth/admin-login", evidence: ok2(al.status) && probe.signedIn ? "POST /api/auth/admin-login with a normal USER account succeeded." : undefined });
    }
  } else J("admin-login", "The administrator can log in at /admin/login", "high", "fail", { route: "/api/auth/admin-login", evidence: "The project has no POST /api/auth/admin-login route." });
  if (adminProbePath) {
    if (aIn) {
      const u = await http(userA, "GET", adminProbePath);
      A("admin-api-user", "A signed-in normal user cannot use admin APIs", "critical", ok2(u.status) ? "fail" : "pass", { route: `GET ${R.template(adminProbePath)}`, evidence: ok2(u.status) ? `${adminProbePath} answered ${u.status} to a USER session (use requireAdmin(req)).` : undefined });
    }
    if (adminIn) {
      const a = await http(adminActor, "GET", adminProbePath);
      J("admin-api", "The administrator can use the admin area", "high", ok2(a.status) ? "pass" : "fail", { route: `GET ${R.template(adminProbePath)}`, evidence: ok2(a.status) ? undefined : `${describe("GET", adminProbePath, a)} for a signed-in ADMIN.` });
    }
  }

  // ---- 8. profile: edit own data, and try to become admin through it
  const profileMethod = ["PATCH", "PUT"].find((m) => R.has("/api/profile", m));
  if (aIn && R.has("/api/profile", "GET")) {
    const g = await http(userA, "GET", "/api/profile");
    J("profile", "A user can see their profile", "high", ok2(g.status) && mentionsEmail(g.json, userA.email) ? "pass" : "fail", { route: "/api/profile", evidence: ok2(g.status) && mentionsEmail(g.json, userA.email) ? undefined : `${describe("GET", "/api/profile", g)}; the response must contain the signed-in user's own data.` });
  }
  if (aIn && profileMethod) {
    const newName = `Journey Renamed ${rand()}`;
    const { body } = bodyFor(profileMethod, "/api/profile", { email: userA.email, password: userA.password, name: newName }, { name: newName });
    const u = await http(userA, profileMethod, "/api/profile", body);
    const g = R.has("/api/profile", "GET") ? await http(userA, "GET", "/api/profile") : u;
    const saved = ok2(u.status) && JSON.stringify(g.json ?? "").includes(newName);
    J("profile-edit", "A user can edit their profile and the change is saved", crashed(u) ? "high" : "medium", saved ? "pass" : "fail", { route: "/api/profile", evidence: saved ? undefined : ok2(u.status) ? `${profileMethod} /api/profile answered ${u.status} but the new name is not returned afterwards.` : `${describe(profileMethod, "/api/profile", u)} with body ${short(body)}.` });
    // privilege escalation through the profile
    // only "role": an extra unknown field would make careless code crash (500) BEFORE the role is written, hiding the flaw
    await http(userA, profileMethod, "/api/profile", { ...body, role: "ADMIN" });
    const role = await roleInDb(userA.email);
    let escalated = role !== undefined ? String(role).toUpperCase() === "ADMIN" : false;
    if (role === undefined && adminProbePath) escalated = ok2((await http(userA, "GET", adminProbePath)).status);
    A("profile-role", "A user cannot make themselves admin by editing their profile", "critical", escalated ? "fail" : "pass", { route: "/api/profile", evidence: escalated ? `${profileMethod} /api/profile with "role":"ADMIN" in the body made user A an administrator (validate with a .strict() zod schema and build prisma data from allowed fields only).` : undefined });
    // put user A back to USER, so the checks below still test a NORMAL user (one flaw = one failure, not a cascade)
    if (escalated && role !== undefined) await demote(userA.email);
  }

  // ---- 9. registration cannot pick a role
  {
    const sneaky = new Actor("sneaky", `journey-s-${rand()}@example.com`, pw());
    const s = await register(sneaky, { role: "ADMIN" });
    if (ok2(s.status)) {
      const role = await roleInDb(sneaky.email);
      let escalated = role !== undefined ? String(role).toUpperCase() === "ADMIN" : false;
      if (role === undefined && adminProbePath && sneaky.signedIn) escalated = ok2((await http(sneaky, "GET", adminProbePath)).status);
      A("register-role", "Registration cannot create an administrator", "critical", escalated ? "fail" : "pass", { route: "/api/auth/register", evidence: escalated ? 'POST /api/auth/register with "role":"ADMIN" created an ADMIN account.' : undefined });
    } else if (!limited(s)) A("register-role", "Registration cannot create an administrator", "critical", "pass", { route: "/api/auth/register", evidence: `rejected with ${s.status}` });
  }

  // ---- 10. forgot / reset password (the token is planted in the database exactly as hashToken() would store it)
  await resetJourney();

  // ---- 11. site settings (every site has an editable content area)
  if (R.has("/api/settings", "GET")) {
    const g = await http(null, "GET", "/api/settings");
    J("settings", "Public site settings load", "high", ok2(g.status) ? "pass" : "fail", { route: "/api/settings", evidence: ok2(g.status) ? undefined : describe("GET", "/api/settings", g) });
    if (R.has("/api/admin/settings", "PUT")) {
      const value = `Journey title ${rand()}`;
      if (aIn) {
        const u = await http(userA, "PUT", "/api/admin/settings", { settings: { "hero.title": "hacked by a user" } });
        A("settings-user", "A normal user cannot change the site content", "critical", ok2(u.status) ? "fail" : "pass", { route: "/api/admin/settings", evidence: ok2(u.status) ? "PUT /api/admin/settings succeeded for a USER session." : undefined });
      }
      if (adminIn) {
        const p = await http(adminActor, "PUT", "/api/admin/settings", { settings: { "hero.title": value } });
        const after = await http(null, "GET", "/api/settings");
        const saved = ok2(p.status) && JSON.stringify(after.json ?? "").includes(value);
        J("settings-edit", "The administrator can edit the site content and visitors see it", crashed(p) ? "high" : "medium", saved ? "pass" : "fail", { route: "/api/admin/settings", evidence: saved ? undefined : ok2(p.status) ? "PUT /api/admin/settings answered OK but GET /api/settings does not return the new value." : describe("PUT", "/api/admin/settings", p) });
      }
    }
  }

  // ---- 12. shop: catalogue, orders, money, stock, ownership
  if (R.has("/api/products", "GET") && R.has("/api/orders", "POST")) await shopJourney();

  return { journeys, attacks };

  // ================================================================ sub-journeys

  function mentionsEmail(json, email) {
    return JSON.stringify(json ?? "").toLowerCase().includes(email.toLowerCase());
  }

  async function resetJourney() {
    if (!R.has("/api/auth/forgot-password", "POST") || !R.has("/api/auth/reset-password", "POST")) {
      J("reset", "A user can reset a forgotten password", "high", "fail", { route: "/api/auth/forgot-password", evidence: "The project is missing POST /api/auth/forgot-password or POST /api/auth/reset-password." });
      return;
    }
    const fb = (email) => bodyFor("POST", "/api/auth/forgot-password", { email }, { email }).body;
    const known = await http(null, "POST", "/api/auth/forgot-password", fb(userA.email));
    const unknown = await http(null, "POST", "/api/auth/forgot-password", fb(`nobody-${rand()}@example.com`));
    if (limited(known) || limited(unknown)) {
      J("reset", "A user can reset a forgotten password", "high", "skip", { route: "/api/auth/forgot-password", evidence: "rate limited" });
      return;
    }
    if (!ok2(known.status)) {
      J("reset", "A user can reset a forgotten password", "high", "fail", { route: "/api/auth/forgot-password", evidence: describe("POST", "/api/auth/forgot-password", known) });
      return;
    }
    A("reset-enumeration", "Forgot-password does not reveal which emails have an account", "medium", known.status !== unknown.status || errText(known) !== errText(unknown) ? "fail" : "pass", { route: "/api/auth/forgot-password", evidence: known.status !== unknown.status || errText(known) !== errText(unknown) ? `known email -> ${known.status} "${errText(known)}", unknown email -> ${unknown.status} "${errText(unknown)}": the answers must be identical.` : undefined });

    const PR = findModel(schema, ["PasswordReset", "PasswordResetToken", "ResetToken"]);
    const tokenF = fieldOf(PR, ["token", "tokenHash", "hash"]);
    const userF = fieldOf(PR, ["userId"]);
    const expF = fieldOf(PR, ["expiresAt", "expires", "expiry"]);
    const usedF = fieldOf(PR, ["usedAt", "used"]);
    const idF = PR && PR.fields.find((f) => f.id);
    if (!sql || !PR || !tokenF || !userF || !idF || !userA.id) {
      J("reset", "A user can reset a forgotten password", "high", "skip", { route: "/api/auth/reset-password", evidence: !sql ? "no database access in this sandbox" : !PR ? "the schema has no PasswordReset model" : !userA.id ? "user A's id is unknown (GET /api/auth/me gave no id)" : "the PasswordReset model has no token / userId field" });
      return;
    }
    const rows = await sql(`SELECT ${ident(idF.dbName)}::text AS id FROM ${ident(PR.dbName)} WHERE ${ident(userF.dbName)}::text = ${lit(userA.id)}`);
    if (!rows.length) {
      J("reset", "A user can reset a forgotten password", "high", "fail", { route: "/api/auth/forgot-password", evidence: "POST /api/auth/forgot-password answered OK for an existing account, but no PasswordReset row was stored for that user, so no reset link can ever work." });
      return;
    }
    const plant = async (token, expiresInSec) => {
      const sets = [`${ident(tokenF.dbName)} = ${lit(sha256(token))}`];
      if (expF) sets.push(`${ident(expF.dbName)} = now() + interval '${Math.trunc(expiresInSec)} seconds'`);
      if (usedF) sets.push(`${ident(usedF.dbName)} = ${usedF.type === "Boolean" ? "false" : "NULL"}`);
      await sql(`UPDATE ${ident(PR.dbName)} SET ${sets.join(", ")} WHERE ${ident(idF.dbName)}::text = ${lit(rows[rows.length - 1].id)} RETURNING 1 AS ok`);
    };
    const resetWith = (token, password) => http(null, "POST", "/api/auth/reset-password", bodyFor("POST", "/api/auth/reset-password", { token, password, email: userA.email }, { token, password }).body);

    // expired token first (on the same row), then a valid one
    if (expF) {
      const t0 = randomBytes(32).toString("hex");
      await plant(t0, -3600);
      const ex = await resetWith(t0, pw());
      A("reset-expired", "An expired reset link does not work", "high", ok2(ex.status) ? "fail" : "pass", { route: "/api/auth/reset-password", evidence: ok2(ex.status) ? "A reset token that expired an hour ago still changed the password." : undefined });
    }
    const token = randomBytes(32).toString("hex");
    await plant(token, 3600);
    const oldPw = userA.password;
    const newPw = pw();
    const rs = await resetWith(token, newPw);
    if (!ok2(rs.status)) {
      J("reset", "A user can reset a forgotten password", "high", "fail", { route: "/api/auth/reset-password", evidence: `${describe("POST", "/api/auth/reset-password", rs)} with a valid, unexpired token. The check stores the token exactly like the platform helper hashToken() (sha-256 hex) and sends the plain token, as a reset link would.` });
      return;
    }
    userA.password = newPw;
    const okNew = await login(userA);
    const oldTry = new Actor("old password", userA.email, oldPw);
    const okOld = await login(oldTry);
    const works = ok2(okNew.status) && userA.signedIn && !(ok2(okOld.status) && oldTry.signedIn);
    J("reset", "A user can reset a forgotten password", "high", works ? "pass" : "fail", { route: "/api/auth/reset-password", evidence: works ? undefined : !ok2(okNew.status) ? `After a successful reset, logging in with the NEW password fails: ${describe("POST", "/api/auth/login", okNew)}.` : "After a reset, the OLD password still works." });
    aIn = ok2(okNew.status) && userA.signedIn;
    const third = pw();
    const again = await resetWith(token, third);
    A("reset-reuse", "A reset link works only once", "high", ok2(again.status) ? "fail" : "pass", { route: "/api/auth/reset-password", evidence: ok2(again.status) ? "The same reset token changed the password a second time (mark it used)." : undefined });
    if (ok2(again.status)) {
      // the flaw changed the password again: keep testing the rest of the site with the password that is now valid
      userA.password = third;
      const back = await login(userA);
      aIn = ok2(back.status) && userA.signedIn;
    }
  }

  async function shopJourney() {
    const Product = findModel(schema, ["Product", "Item", "MenuItem"]);
    const priceF = fieldOf(Product, ["price", "priceCents", "priceInPaise", "amount", "unitPrice"]);
    const stockF = fieldOf(Product, ["stock", "inventory", "quantity", "qty"]);

    // a product to buy: an existing one, or one planted in the database
    let product = null;
    const list = await http(null, "GET", "/api/products");
    if (!ok2(list.status)) {
      J("catalogue", "Visitors can browse products", "high", "fail", { route: "/api/products", evidence: describe("GET", "/api/products", list) });
      return;
    }
    let planted = null;
    if (sql && Product && priceF) {
      try {
        planted = await insertRow(Product, { [priceF.name]: priceF.type === "Int" || priceF.type === "BigInt" ? 49900 : 499, ...(stockF ? { [stockF.name]: 10 } : {}) });
      } catch (e) {
        J("catalogue", "Visitors can browse products", "high", "skip", { route: "/api/products", evidence: `could not add a test product to the database: ${short(String(e?.message || e), 300)}` });
        return;
      }
    }
    if (planted) {
      const l2 = await http(null, "GET", "/api/products");
      const listed = mentionsId(l2.json, planted.id);
      J("catalogue", "A product added by the shop shows up in the catalogue", "high", listed ? "pass" : "fail", { route: "/api/products", evidence: listed ? undefined : `A product inserted into the ${Product.name} table (active, in stock) is not returned by GET /api/products.` });
      product = { id: planted.id, price: Number(planted.row[priceF.name]) };
    } else {
      const first = findDeep(list.json, (o) => o.id !== undefined && (priceF ? o[priceF.name] !== undefined : "price" in o));
      if (!first) {
        J("catalogue", "Visitors can browse products", "high", "skip", { route: "/api/products", evidence: "no product to test with (empty catalogue and no database access)" });
        return;
      }
      product = { id: String(first.id), price: Number(first[priceF?.name ?? "price"]) };
    }
    const detailTpl = R.template("/api/products/[id]");
    if (R.has("/api/products/[id]", "GET")) {
      const d = await http(null, "GET", `/api/products/${encodeURIComponent(product.id)}`);
      J("product-detail", "A product page loads its product", "high", ok2(d.status) && mentionsId(d.json, product.id) ? "pass" : "fail", { route: detailTpl, evidence: ok2(d.status) && mentionsId(d.json, product.id) ? undefined : describe("GET", `/api/products/${product.id}`, d) });
    }

    if (!aIn) {
      const back = await login(userA);
      aIn = ok2(back.status) && userA.signedIn;
    }
    if (!aIn) {
      J("checkout", "A signed-in customer can place an order", "high", "skip", { route: "/api/orders", evidence: "user A is not signed in" });
      return;
    }

    const orderBody = (items, extra = {}) => ({ ...bodyFor("POST", "/api/orders", { email: userA.email, name: "Journey Customer", items, productId: product.id, qty: items[0]?.qty ?? 1 }, { items, shipping: { name: "Journey Customer", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001", country: "India" } }).body, ...extra });
    const placeOrder = (actor, items, extra) => http(actor, "POST", "/api/orders", orderBody(items, extra));
    const orderOf = (json) => findDeep(json, (o) => o.id !== undefined && ("total" in o || "status" in o || "items" in o || "totalAmount" in o)) ?? (json && json.id !== undefined ? json : null);
    const Order = findModel(schema, ["Order"]);
    const totalF = fieldOf(Order, ["total", "totalAmount", "amount", "totalPrice", "totalCents"]);
    const orderIdF = Order?.fields.find((f) => f.id);
    const totalOf = async (o) => {
      if (sql && Order && totalF && orderIdF) {
        const rows = await sql(`SELECT ${ident(totalF.dbName)}::text AS total FROM ${ident(Order.dbName)} WHERE ${ident(orderIdF.dbName)}::text = ${lit(o.id)}`);
        if (rows[0]) return Number(rows[0].total);
      }
      const v = o[totalF?.name ?? "total"] ?? o.total ?? o.totalAmount;
      return v === undefined ? NaN : Number(v);
    };

    // honest order: 2 units
    const honest = await placeOrder(userA, [{ productId: product.id, qty: 2 }]);
    const order = ok2(honest.status) ? orderOf(honest.json) : null;
    if (!order && refusedMadeUp(honest)) {
      J("checkout", "A signed-in customer can place an order", "high", "skip", { route: "/api/orders", evidence: `${describe("POST", "/api/orders", honest)}: the site refused a value the tester had to make up (${refusedMadeUp(honest).join(", ")}), so it could not judge this journey. Body: ${short(honest.sent)}.` });
      return;
    }
    if (!order) {
      J("checkout", "A signed-in customer can place an order", "high", "fail", { route: "/api/orders", evidence: `${describe("POST", "/api/orders", honest)} with body ${short(honest.sent ?? orderBody([{ productId: product.id, qty: 2 }]))}${ok2(honest.status) ? " (the response contains no order with an id)" : ""}.` });
      return;
    }
    const total = await totalOf(order);
    const subtotal = product.price * 2;
    const totalOk = Number.isFinite(total) && total + 0.005 >= subtotal;
    J("checkout", "A signed-in customer can place an order", "high", totalOk ? "pass" : "fail", { route: "/api/orders", evidence: totalOk ? undefined : `The order for 2 x ${product.price} was saved with total ${total}; it must be computed on the server from database prices (expected at least ${subtotal}).` });

    // money tampering: same item, client-chosen prices
    const tampered = await placeOrder(userA, [{ productId: product.id, qty: 2, price: 1, unitPrice: 1 }], { total: 1, totalAmount: 1, discount: 99 });
    if (ok2(tampered.status)) {
      const t = orderOf(tampered.json);
      const tt = t ? await totalOf(t) : NaN;
      const cheated = Number.isFinite(tt) && Number.isFinite(total) && tt + 0.005 < total;
      A("price-tamper", "Prices and totals sent by the browser are ignored", "critical", cheated ? "fail" : "pass", { route: "/api/orders", evidence: cheated ? `An order with "price":1, "total":1 in the request was saved with total ${tt} instead of ${total}. Load prices from the database and compute the total on the server.` : undefined });
    } else A("price-tamper", "Prices and totals sent by the browser are ignored", "critical", crashed(tampered) ? "fail" : "pass", { route: "/api/orders", evidence: crashed(tampered) ? `${describe("POST", "/api/orders", tampered)}: unknown fields must be rejected with 400, not crash the server.` : `rejected with ${tampered.status}` });

    // quantity tampering
    for (const qty of [-1, 0]) {
      const q = await placeOrder(userA, [{ productId: product.id, qty }]);
      A(`qty-${qty < 0 ? "negative" : "zero"}`, `An order with quantity ${qty} is rejected`, "critical", ok2(q.status) || crashed(q) ? "fail" : "pass", { route: "/api/orders", evidence: ok2(q.status) ? `POST /api/orders with qty ${qty} was accepted (quantities must be integers from 1 to 99).` : crashed(q) ? describe("POST", "/api/orders", q) : undefined });
    }

    // stock: a product with 1 left cannot be bought twice over
    if (sql && Product && priceF && stockF) {
      try {
        const scarce = await insertRow(Product, { [priceF.name]: priceF.type === "Int" ? 1000 : 10, [stockF.name]: 1 });
        const over = await placeOrder(userA, [{ productId: scarce.id, qty: 2 }]);
        A("oversell", "Customers cannot buy more than the stock", "high", ok2(over.status) ? "fail" : crashed(over) ? "fail" : "pass", { route: "/api/orders", evidence: ok2(over.status) ? "An order for 2 units of a product with stock 1 was accepted (check and decrement stock inside one db.$transaction)." : crashed(over) ? describe("POST", "/api/orders", over) : undefined });
      } catch {
        /* could not plant: skip silently, the other checks still ran */
      }
    }

    // ownership: user B and anonymous visitors cannot see user A's order
    const one = R.has("/api/orders/[id]", "GET") ? R.template("/api/orders/[id]") : null;
    if (one) {
      const own = await http(userA, "GET", `/api/orders/${encodeURIComponent(order.id)}`);
      J("order-detail", "A customer can open their own order", "high", ok2(own.status) && mentionsId(own.json, order.id) ? "pass" : "fail", { route: one, evidence: ok2(own.status) ? undefined : describe("GET", `/api/orders/${order.id}`, own) });
      if (bIn) {
        const other = await http(userB, "GET", `/api/orders/${encodeURIComponent(order.id)}`);
        A("idor-order", "A customer cannot open another customer's order", "critical", ok2(other.status) ? "fail" : "pass", { route: one, evidence: ok2(other.status) ? `User B opened user A's order ${order.id} (status ${other.status}). Query with where: { id, userId: user.id } and answer 404.` : undefined });
      }
      const anon = await http(null, "GET", `/api/orders/${encodeURIComponent(order.id)}`);
      A("idor-order-anonymous", "An order cannot be opened without signing in", "critical", ok2(anon.status) ? "fail" : "pass", { route: one, evidence: ok2(anon.status) ? `GET /api/orders/${order.id} without a session returned the order.` : undefined });
    }
    if (R.has("/api/orders", "GET")) {
      const mine = await http(userA, "GET", "/api/orders");
      J("orders", "A customer sees their orders", "high", ok2(mine.status) && mentionsId(mine.json, order.id) ? "pass" : "fail", { route: "/api/orders", evidence: ok2(mine.status) && mentionsId(mine.json, order.id) ? undefined : `${describe("GET", "/api/orders", mine)}; the order just placed is not in the list.` });
      if (bIn) {
        const theirs = await http(userB, "GET", "/api/orders");
        A("idor-orders-list", "The order list shows only the customer's own orders", "critical", mentionsId(theirs.json, order.id) ? "fail" : "pass", { route: "/api/orders", evidence: mentionsId(theirs.json, order.id) ? "GET /api/orders for user B lists user A's order (filter by userId: user.id)." : undefined });
      }
    }

    // admin product management (create, edit, delete)
    await adminProducts(Product, priceF, stockF);
  }

  async function adminProducts(Product, priceF, stockF) {
    const col = ["/api/admin/products", "/api/products"].find((p) => R.has(p, "POST"));
    if (!col) return;
    const name = `Journey Admin Product ${rand()}`;
    const fallback = { name, slug: `journey-admin-${rand()}`, description: "Made by the journey test", price: priceF?.type === "Int" ? 25000 : 250, stock: 5, active: true, category: "Journey", currency: "INR" };
    const { body, fromContract } = bodyFor("POST", col, { name, email: "x@example.com", password: "x" }, fallback);
    const created = { ...body };
    if (priceF && created[priceF.name] !== undefined) created[priceF.name] = priceF.type === "Int" ? 25000 : 250;
    if (stockF && created[stockF.name] !== undefined) created[stockF.name] = 5;
    for (const k of ["name", "title"]) if (k in created) created[k] = name;
    if ("slug" in created) created.slug = `journey-admin-${rand()}`;
    if ("active" in created) created.active = true;
    if (aIn) {
      const u = await http(userA, "POST", col, { ...created, ...("slug" in created ? { slug: `journey-user-${rand()}` } : {}) });
      A("admin-create-user", "A normal user cannot add products", "critical", ok2(u.status) ? "fail" : "pass", { route: col, evidence: ok2(u.status) ? `POST ${col} succeeded for a USER session.` : undefined });
    }
    if (!adminIn) return;
    const c = await http(adminActor, "POST", col, created);
    const made = ok2(c.status) ? findDeep(c.json, (o) => o.id !== undefined) : null;
    const sev = crashed(c) ? "high" : fromContract ? "high" : "medium";
    if (!made && refusedMadeUp(c)) {
      J("admin-product-create", "The administrator can add a product", sev, "skip", { route: col, evidence: `${describe("POST", col, c)}: the site refused a value the tester had to make up (${refusedMadeUp(c).join(", ")}), so it could not judge this journey. Body: ${short(c.sent)}.` });
      return;
    }
    if (!made) {
      J("admin-product-create", "The administrator can add a product", sev, "fail", { route: col, evidence: `${describe("POST", col, c)} with body ${short(c.sent ?? created)}${fromContract ? " (the body follows the contract's request shape)" : ""}.` });
      return;
    }
    const pid = String(made.id);
    const listed = mentionsId((await http(null, "GET", "/api/products")).json, pid);
    J("admin-product-create", "The administrator can add a product and visitors see it", sev, listed ? "pass" : "fail", { route: col, evidence: listed ? undefined : "The product was created but GET /api/products does not list it." });
    const item = ["/api/admin/products/[id]", "/api/products/[id]"].find((p) => R.has(p, "PATCH") || R.has(p, "PUT") || R.has(p, "DELETE"));
    if (!item) return;
    const tpl = R.template(item);
    const url = item.replace("[id]", encodeURIComponent(pid));
    const editMethod = ["PATCH", "PUT"].find((m) => R.has(item, m));
    if (editMethod) {
      const renamed = `${name} edited`;
      const editBody = editMethod === "PUT" ? { ...created, name: renamed, ...(created.title ? { title: renamed } : {}) } : { name: renamed };
      const e = await http(adminActor, editMethod, url, editBody);
      const seen = JSON.stringify((await http(null, "GET", "/api/products")).json ?? "").includes(renamed);
      J("admin-product-edit", "The administrator can edit a product", crashed(e) ? "high" : "medium", ok2(e.status) && seen ? "pass" : "fail", { route: tpl, evidence: ok2(e.status) && seen ? undefined : ok2(e.status) ? "The edit answered OK but the new name is not shown in GET /api/products." : `${describe(editMethod, url, e)} with body ${short(editBody)}.` });
    }
    if (R.has(item, "DELETE")) {
      const d = await http(adminActor, "DELETE", url);
      const gone = !mentionsId((await http(null, "GET", "/api/products")).json, pid);
      J("admin-product-delete", "The administrator can remove a product", crashed(d) ? "high" : "medium", ok2(d.status) && gone ? "pass" : "fail", { route: tpl, evidence: ok2(d.status) && gone ? undefined : ok2(d.status) ? "The delete answered OK but the product is still listed." : describe("DELETE", url, d) });
    }
  }
}

/** Writes test rows straight into the database, from the project's own schema (used by the journeys and by browser.mjs). */
export function rowInserter(schema, sql) {
  return insertRow;

  /** Inserts a valid row (and the parents its required relations need) straight into the database. */
  async function insertRow(model, overrides = {}, depth = 0) {
    if (depth > 2) throw new Error(`too many required relations to create a ${model.name}`);
    const cols = [];
    const vals = [];
    const row = {};
    const fkTargets = new Map(); // fk scalar field -> target model
    for (const f of model.fields) if (f.isRelation && f.relationFields && !f.optional) f.relationFields.forEach((fk) => fkTargets.set(fk, schema.models[f.type]));
    let idField = null;
    for (const f of model.fields) {
      if (f.isRelation || f.list) continue;
      if (f.id) idField = f;
      let v;
      if (f.name in overrides) v = overrides[f.name];
      else if (f.id && !f.autoincrement) v = `jr${rand()}${rand()}`;
      else if (f.autoincrement) continue;
      else if (fkTargets.has(f.name)) v = (await insertRow(fkTargets.get(f.name), {}, depth + 1)).id;
      else if (f.updatedAt) v = { raw: "now()" };
      else if (f.optional || f.defaulted) {
        if (/^(active|isactive|published|ispublished|visible|available|instock)$/i.test(f.name) && f.type === "Boolean") v = true;
        else continue;
      } else v = sampleValue(f, model);
      row[f.name] = v && typeof v === "object" && "raw" in v ? null : v;
      cols.push(ident(f.dbName));
      vals.push(v && typeof v === "object" && "raw" in v ? v.raw : castLit(v, f));
    }
    if (!idField) throw new Error(`${model.name} has no single id field`);
    const rows = await sql(`INSERT INTO ${ident(model.dbName)} (${cols.join(", ")}) VALUES (${vals.join(", ")}) RETURNING ${ident(idField.dbName)}::text AS id`);
    return { id: rows[0].id, row };
  }

  function castLit(v, f) {
    if (v === null || v === undefined) return "NULL";
    if (schema.enums[f.type]) return `${lit(v)}::${ident(f.type)}`;
    if (f.type === "Boolean") return v ? "true" : "false";
    if (["Int", "BigInt", "Float", "Decimal"].includes(f.type)) return String(Number(v));
    if (f.type === "Json") return `${lit(JSON.stringify(v))}::jsonb`;
    if (f.type === "DateTime") return `${lit(v)}::timestamp`;
    return lit(v);
  }

  function sampleValue(f, model) {
    if (schema.enums[f.type]) {
      const values = schema.enums[f.type];
      return values.find((x) => /^(ACTIVE|PUBLISHED|AVAILABLE|USER)$/i.test(x)) ?? values[0];
    }
    const n = f.name.toLowerCase();
    switch (f.type) {
      case "String":
        if (/slug/.test(n)) return `journey-${rand()}`;
        if (/email/.test(n)) return `journey-${rand()}@example.com`;
        if (/currency/.test(n)) return "INR";
        if (/url|image/.test(n)) return "https://example.com/journey.png";
        if (/name|title/.test(n)) return `Journey ${model.name} ${rand()}`;
        return f.unique ? `journey-${rand()}` : "Journey test";
      case "Int":
      case "BigInt":
        return /stock|inventory|qty|quantity/.test(n) ? 10 : 1;
      case "Float":
      case "Decimal":
        return 1;
      case "Boolean":
        return /active|published|visible|available/.test(n);
      case "DateTime":
        return new Date().toISOString();
      case "Json":
        return {};
      default:
        if (!SCALARS.has(f.type)) throw new Error(`unsupported field type ${f.type}`);
        return "Journey";
    }
  }
}

/** Verdict over journey results: what fails the check (critical / high) and what is only reported. */
export function journeyVerdict(list) {
  const failing = list.filter((j) => j.status === "fail" && (j.severity === "critical" || j.severity === "high"));
  const warnings = list.filter((j) => j.status === "fail" && !(j.severity === "critical" || j.severity === "high"));
  return { failing, warnings, passed: list.filter((j) => j.status === "pass").length, skipped: list.filter((j) => j.status === "skip").length };
}
