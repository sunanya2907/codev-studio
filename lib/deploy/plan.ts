// What a deploy sends, decided by plain code (no network): the project name, the files, the site's settings, the health check and
// the DNS steps for a custom domain. Tested on its own (tests/deploy.test.ts).
import { randomBytes } from "node:crypto";
import type { GenFile } from "@/lib/files";
import { scaffoldFiles } from "@/lib/scaffold";
import type { Fetch } from "@/lib/deploy/http";
import type { DomainStatus } from "@/lib/deploy/vercel";

// ------------------------------------------------------------------------------------------------------------- names
/** Vercel project names: lowercase letters, digits and dashes, at most 100 characters, no "---". */
export function projectNameError(name: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(name) || name.includes("---")) return "Site name: lowercase letters, numbers and dashes only (like my-clinic), up to 100 characters.";
  return null;
}
export function suggestProjectName(appName: string): string {
  const s = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{3,}/g, "--").slice(0, 60);
  return s.replace(/-+$/, "") || "my-site";
}

// ------------------------------------------------------------------------------------------------------------- files
export const MAX_DEPLOY_FILES = 600;
export const MAX_DEPLOY_BYTES = 8_000_000;

/** The files that go to Vercel: the project as Export ZIP has it, never a secrets file, never build output. */
export function deployFiles(files: GenFile[]): GenFile[] {
  const out = files.filter((f) => {
    const base = f.path.split("/").pop() || "";
    if (/^\.env/.test(base) && base !== ".env.example") return false;
    if (/(^|\/)(node_modules|\.next|\.git|\.vercel)(\/|$)/.test(f.path)) return false;
    return true;
  });
  const bytes = out.reduce((n, f) => n + Buffer.byteLength(f.content, "utf8"), 0);
  if (out.length > MAX_DEPLOY_FILES) throw new Error(`The project has too many files to deploy (${out.length}).`);
  if (bytes > MAX_DEPLOY_BYTES) throw new Error("The project is too large to deploy in one go.");
  return out;
}

// ---------------------------------------------------------------------------------------------------------- settings
const RESERVED = new Set(["DATABASE_URL", "SESSION_SECRET", "ADMIN_EMAIL", "ADMIN_PASSWORD", "NEXT_PUBLIC_APP_URL", "BUILD_CORE_GATEWAY_URL", "BUILD_CORE_GATEWAY_TOKEN"]);

/** The provider keys a person may add at deploy time: exactly the optional ones the generated .env.example lists. */
export function optionalSiteKeys(): string[] {
  const example = scaffoldFiles("Site").find((f) => f.path === ".env.example")?.content ?? "";
  const keys = [...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]{2,})=/gm)].map((m) => m[1]);
  return [...new Set(keys)].filter((k) => !RESERVED.has(k));
}

/** The person's own keys, checked: only known names, no line breaks, sensible length. Empty values are dropped. */
export function cleanSiteKeys(raw: unknown): { keys: { key: string; value: string }[]; error: string | null } {
  if (raw === undefined || raw === null) return { keys: [], error: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { keys: [], error: "Invalid settings." };
  const allowed = new Set(optionalSiteKeys());
  const keys: { key: string; value: string }[] = [];
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.has(key)) return { keys: [], error: `${key} cannot be set here.` };
    const value = typeof v === "string" ? v.trim() : "";
    if (!value) continue;
    if (value.length > 4000 || /[\r\n]/.test(value)) return { keys: [], error: `${key} does not look right (too long, or several lines).` };
    keys.push({ key, value });
  }
  return { keys, error: null };
}

export const randomSecret = () => randomBytes(36).toString("base64url");
export const randomPassword = () => randomBytes(12).toString("base64url");

/** Everything the site needs on its first deploy. The admin password is shown to the person once and never stored. */
export function firstDeployEnv(o: { databaseUrl: string; adminEmail: string; siteUrl: string; gateway?: { url: string; token: string } | null; own: { key: string; value: string }[] }) {
  const adminPassword = randomPassword();
  const env = [
    { key: "DATABASE_URL", value: o.databaseUrl },
    { key: "SESSION_SECRET", value: randomSecret() },
    { key: "ADMIN_EMAIL", value: o.adminEmail },
    { key: "ADMIN_PASSWORD", value: adminPassword },
    { key: "NEXT_PUBLIC_APP_URL", value: o.siteUrl },
    ...(o.gateway ? [{ key: "BUILD_CORE_GATEWAY_URL", value: o.gateway.url }, { key: "BUILD_CORE_GATEWAY_TOKEN", value: o.gateway.token }] : []),
    ...o.own,
  ];
  return { env, adminPassword };
}

/** On a later deploy of the same site: the database, session secret and admin stay; the address, trial key and own keys update. */
export function redeployEnv(o: { siteUrl: string; gateway?: { url: string; token: string } | null; own: { key: string; value: string }[] }) {
  return [{ key: "NEXT_PUBLIC_APP_URL", value: o.siteUrl }, ...(o.gateway ? [{ key: "BUILD_CORE_GATEWAY_URL", value: o.gateway.url }, { key: "BUILD_CORE_GATEWAY_TOKEN", value: o.gateway.token }] : []), ...o.own];
}

// ------------------------------------------------------------------------------------------------------- the address
/** The site's public address after a production deploy: its shortest *.vercel.app alias (the project's own name when free). */
export function productionUrl(aliases: string[], fallback: string | null): string | null {
  const own = aliases.filter((a) => /^[a-z0-9.-]+\.vercel\.app$/.test(a)).sort((a, b) => a.length - b.length)[0];
  const host = own ?? (fallback && /^[a-z0-9.-]+\.vercel\.app$/.test(fallback) ? fallback : null);
  return host ? "https://" + host : null;
}
export const expectedUrl = (projectName: string) => `https://${projectName}.vercel.app`;

// ------------------------------------------------------------------------------------------------------- health check
export type HealthCheck = { name: string; ok: boolean; detail: string };
export type Health = { ok: boolean; checkedAt: string; checks: HealthCheck[] };

/** The addresses the one-click hosts give a site (and only these, or a domain the person connected, are ever fetched). */
const HOST_SUFFIXES = /\.(vercel\.app|onrender\.com|up\.railway\.app|herokuapp\.com|ondigitalocean\.app)$/;

/** Only addresses Build_Core itself handed out (the Vercel alias or a domain the person connected) are ever fetched. */
export function safeSiteUrl(u: string, allowedHosts: string[] = []): URL | null {
  try {
    const x = new URL(u);
    if (x.protocol !== "https:" || x.username || x.password || x.port) return null;
    if (HOST_SUFFIXES.test(x.hostname) || allowedHosts.includes(x.hostname)) return x;
    return null;
  } catch {
    return null;
  }
}

/** Is the live site answering: the home page, the robots file and a database-backed API (site settings). */
export async function healthCheck(siteUrl: string, fetchFn: Fetch = fetch, allowedHosts: string[] = []): Promise<Health> {
  const base = safeSiteUrl(siteUrl, allowedHosts);
  const checkedAt = new Date().toISOString();
  if (!base) return { ok: false, checkedAt, checks: [{ name: "address", ok: false, detail: "Not a site address Build_Core can check." }] };
  const get = async (path: string) => {
    try {
      const r = await fetchFn(new URL(path, base).toString(), { redirect: "manual", signal: AbortSignal.timeout(15_000), cache: "no-store", headers: { "User-Agent": "Build_Core health check" } });
      const text = await r.text().catch(() => "");
      return { status: r.status, text: text.slice(0, 20_000) };
    } catch {
      return { status: 0, text: "" };
    }
  };
  const [home, robots, settings] = await Promise.all([get("/"), get("/robots.txt"), get("/api/settings")]);
  const checks: HealthCheck[] = [];
  const protectedSite = home.status === 401 || home.status === 403;
  checks.push({
    name: "home page",
    ok: home.status === 200 && /<html/i.test(home.text),
    detail: home.status === 200 ? "opens" : protectedSite ? "blocked by Vercel's Deployment Protection (turn it off for production in the project's settings)" : home.status ? `answers ${home.status}` : "no answer",
  });
  checks.push({ name: "robots.txt", ok: robots.status === 200 && /user-agent/i.test(robots.text), detail: robots.status === 200 ? "served" : robots.status ? `answers ${robots.status}` : "no answer" });
  // the site's settings come from its database: a 200 proves the database is connected and the schema is in place
  if (settings.status === 404) checks.push({ name: "database", ok: true, detail: "not checked (this site has no /api/settings)" });
  else checks.push({ name: "database", ok: settings.status === 200, detail: settings.status === 200 ? "connected" : settings.status ? `site settings answer ${settings.status}` : "no answer" });
  return { ok: checks.every((c) => c.ok), checkedAt, checks };
}

// ------------------------------------------------------------------------------------------------------------ domains
/** A domain a person can connect: a real hostname, not a Vercel or Build_Core address. Returned lowercase. */
export function cleanDomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const d = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (d.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) return null;
  if (/(^|\.)(vercel\.app|vercel\.com|now\.sh|localhost)$/.test(d)) return null;
  return d;
}
/** "shop.example.com" is a subdomain (CNAME); "example.com" and "example.co.in" are apex domains (A record). */
export function isApex(domain: string): boolean {
  const parts = domain.split(".");
  const twoLevelTld = /^(co|com|net|org|gov|edu|ac|gen|firm|ind)\.(in|uk|au|nz|za|jp|br)$/.test(parts.slice(-2).join("."));
  return parts.length === (twoLevelTld ? 3 : 2);
}

export type DnsRecord = { type: "A" | "CNAME" | "TXT"; name: string; value: string; why: string };

/** The exact DNS records the person adds at their domain provider, from Vercel's own recommendation. */
export function dnsRecords(s: DomainStatus): DnsRecord[] {
  const out: DnsRecord[] = [];
  const apex = isApex(s.name);
  const host = apex ? "@" : s.name.split(".").slice(0, isApexHostCount(s.name)).join(".");
  if (s.misconfigured) {
    if (apex) out.push({ type: "A", name: "@", value: s.recommendedIPv4 || "76.76.21.21", why: "points the domain to Vercel" });
    else out.push({ type: "CNAME", name: host, value: s.recommendedCNAME || "cname.vercel-dns.com", why: "points the subdomain to Vercel" });
  }
  for (const v of s.verification) out.push({ type: v.type === "TXT" ? "TXT" : (v.type as DnsRecord["type"]), name: v.domain, value: v.value, why: "proves the domain is yours (it is used by another Vercel account)" });
  return out;
}
function isApexHostCount(domain: string): number {
  const parts = domain.split(".");
  const twoLevelTld = /^(co|com|net|org|gov|edu|ac|gen|firm|ind)\.(in|uk|au|nz|za|jp|br)$/.test(parts.slice(-2).join("."));
  return parts.length - (twoLevelTld ? 3 : 2);
}
