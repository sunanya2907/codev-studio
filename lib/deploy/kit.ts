// The "deploy kit" for a guided host (lib/deploy/catalog.ts): everything the person pastes into their host, made for them once:
// the database URL (theirs, or a new Neon database), a random session secret and admin password, the site address, the
// Build_Core trial key and their own provider keys, as a ready .env block, plus the steps for that host. Nothing here is stored.
import type { Host } from "@/lib/deploy/catalog";
import { firstDeployEnv } from "@/lib/deploy/plan";

/** KEY="value" lines; a value with a quote or backslash is escaped so every host and docker compose reads it the same. */
export function envBlock(env: { key: string; value: string }[]): string {
  return env.map((v) => `${v.key}="${v.value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join("\n") + "\n";
}

/** The address the site will have, as typed by the person; anything unusable becomes a placeholder to replace. */
export function cleanSiteUrl(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  try {
    const u = new URL(/^https?:\/\//.test(s) ? s : "https://" + s);
    if (s && /^[a-z0-9.-]+\.[a-z]{2,}$|^\d+\.\d+\.\d+\.\d+$/i.test(u.hostname) && !u.username && !u.password) return u.origin;
  } catch {
    /* placeholder below */
  }
  return "https://your-domain.com";
}

export function buildKit(o: {
  host: Host;
  databaseUrl: string | null; // null: the VPS uses the database in docker-compose.yml
  adminEmail: string;
  siteUrl: string;
  gateway: { url: string; token: string } | null;
  own: { key: string; value: string }[];
}) {
  const { env, adminPassword } = firstDeployEnv({ databaseUrl: o.databaseUrl ?? "", adminEmail: o.adminEmail, siteUrl: o.siteUrl, gateway: o.gateway, own: o.own });
  const lines = o.databaseUrl ? env : env.filter((v) => v.key !== "DATABASE_URL");
  const notes = [
    "Keep these settings private: they include your database password and the admin password.",
    ...(o.siteUrl === "https://your-domain.com" ? ["Replace https://your-domain.com in NEXT_PUBLIC_APP_URL with your site's real address once you know it."] : []),
    ...(o.gateway ? ["BUILD_CORE_GATEWAY_* are trial keys for emails, AI and test payments: they stop after 7 days. Add your own provider keys for real use."] : []),
  ];
  return { host: { id: o.host.id, name: o.host.name, url: o.host.url }, steps: o.host.steps, env: envBlock(lines), adminEmail: o.adminEmail, adminPassword, notes };
}
