// The person's own Neon account (https://neon.com/docs/reference/api): one PostgreSQL database per deployed website.
//   POST   /api/v2/projects                     create it (name, region, Postgres version) -> connection_uris[0].connection_uri
//   GET    /api/v2/users/me/organizations       a personal API key must name its organization (org_id)
//   DELETE /api/v2/projects/{id}                remove it again when the deploy could not even start (nothing left behind)
// The connection string is handed to Vercel as an encrypted setting and is never stored by Build_Core.
import { callJson, cleanMessage, DeployApiError, type Fetch } from "@/lib/deploy/http";

/* eslint-disable @typescript-eslint/no-explicit-any -- Neon's JSON is read field by field, every value is checked before use */

const API = "https://console.neon.tech/api/v2";

export const NEON_REGIONS = {
  "aws-ap-southeast-1": { label: "Singapore (closest to India)", vercel: "sin1" },
  "aws-us-east-1": { label: "US East (Virginia)", vercel: "iad1" },
  "aws-eu-central-1": { label: "Europe (Frankfurt)", vercel: "fra1" },
} as const;
export type NeonRegion = keyof typeof NEON_REGIONS;
export const DEFAULT_REGION: NeonRegion = "aws-ap-southeast-1";
export const isNeonRegion = (r: unknown): r is NeonRegion => typeof r === "string" && r in NEON_REGIONS;

function fail(what: string, r: { status: number; data: any }): never {
  const raw = r.data?.message ?? r.data?.error?.message;
  const msg =
    r.status === 401 || r.status === 403
      ? "Neon did not accept this API key. Create a new one at console.neon.tech (Account settings, API keys)."
      : r.status === 422 && /limit/i.test(String(raw))
        ? "Your Neon plan has no room for another project. Delete an unused project in Neon, or use a paid plan."
        : `${what}: ${cleanMessage(raw) || "Neon error " + r.status}`;
  throw new DeployApiError(msg, r.status, "neon");
}

export function neonClient(apiKey: string, fetchFn: Fetch = fetch) {
  const call = (path: string, init?: Parameters<typeof callJson>[3]) => callJson<any>(fetchFn, API + path, apiKey, init);

  const create = (name: string, region: NeonRegion, orgId?: string) => call("/projects", { body: { project: { name, region_id: region, pg_version: 17, ...(orgId ? { org_id: orgId } : {}) } }, timeoutMs: 60_000 });

  return {
    /** A new database for the site. Returns its id and the connection string (with sslmode=require). */
    async createDatabase(name: string, region: NeonRegion): Promise<{ projectId: string; databaseUrl: string }> {
      let r = await create(name, region);
      // a personal API key must say which organization the project belongs to
      if (!r.ok && r.status >= 400 && r.status < 500 && /org_id|organization/i.test(String(r.data?.message ?? ""))) {
        const orgs = await call("/users/me/organizations");
        const list: any[] = Array.isArray(orgs.data?.organizations) ? orgs.data.organizations : [];
        const orgId = typeof list[0]?.id === "string" ? list[0].id : "";
        if (!orgId) fail("Neon needs an organization for this API key, and none was found", r);
        r = await create(name, region, orgId);
      }
      if (!r.ok) fail("Neon could not create the database", r);
      const projectId = typeof r.data?.project?.id === "string" ? r.data.project.id : "";
      const uri = typeof r.data?.connection_uris?.[0]?.connection_uri === "string" ? r.data.connection_uris[0].connection_uri : "";
      if (!projectId || !/^postgres(ql)?:\/\//.test(uri)) throw new DeployApiError("Neon created the project but returned no connection string.", 502, "neon");
      return { projectId, databaseUrl: withSsl(uri) };
    },

    /** Best effort: removes a database that was created for a deploy that could not start. Never throws. */
    async deleteDatabase(projectId: string): Promise<boolean> {
      const r = await call(`/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
      return r.ok;
    },
  };
}

export type NeonClient = ReturnType<typeof neonClient>;

export function withSsl(uri: string): string {
  if (/[?&]sslmode=/.test(uri)) return uri;
  return uri + (uri.includes("?") ? "&" : "?") + "sslmode=require";
}
