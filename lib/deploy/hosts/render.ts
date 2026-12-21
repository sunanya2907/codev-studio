// Render (REST API, https://api-docs.render.com): builds from the person's GitHub repository with the project's Dockerfile.
//   GET  /v1/owners                                 the workspace (ownerId)
//   POST /v1/services                               a web service: repo, branch, Docker runtime, plan, region, settings
//   PUT  /v1/services/{id}/env-vars/{key}           one setting
//   POST /v1/services/{id}/deploys                  build and start the current commit
//   GET  /v1/services/{id}/deploys/{deploy}         its state
//   POST /v1/services/{id}/custom-domains           a domain the person owns
// Render's API cannot create free services: the service is created on the Starter plan (paid by the person, about $7/month).
// Render must be allowed to read the repository (connect GitHub in Render once).
import { callJson, cleanMessage, DeployApiError, type Fetch } from "@/lib/deploy/http";
import type { HostAdapter, HostState } from "@/lib/deploy/hosts/types";

/* eslint-disable @typescript-eslint/no-explicit-any -- Render's JSON is read field by field */

const API = "https://api.render.com/v1";
export const RENDER_PLAN = "starter";

function fail(what: string, r: { status: number; data: any }): never {
  const raw = String(r.data?.message ?? "");
  const msg =
    r.status === 401 || r.status === 403
      ? "Render did not accept this API key. Create one in Render: Account settings, API Keys."
      : /repo|github|access/i.test(raw) && r.status < 500
        ? "Render cannot read the GitHub repository. In Render, connect your GitHub account (or give Render access to this repository), then try again."
        : r.status === 402 || /payment|card|billing/i.test(raw)
          ? "Render needs a payment method for this service (its API creates paid Starter services only)."
          : `${what}: ${cleanMessage(raw) || "Render error " + r.status}`;
  throw new DeployApiError(msg, r.status, "render");
}

const STATES: Record<string, HostState> = {
  created: "QUEUED",
  queued: "QUEUED",
  build_in_progress: "BUILDING",
  update_in_progress: "BUILDING",
  pre_deploy_in_progress: "BUILDING",
  live: "READY",
  build_failed: "ERROR",
  update_failed: "ERROR",
  pre_deploy_failed: "ERROR",
  canceled: "CANCELED",
  deactivated: "CANCELED",
};

export function renderHost(apiKey: string, fetchFn: Fetch = fetch): HostAdapter {
  const call = (path: string, init?: Parameters<typeof callJson>[3]) => callJson<any>(fetchFn, API + path, apiKey, init);
  return {
    id: "render",
    needsRepo: true,
    regions: [
      { id: "singapore", label: "Singapore (closest to India)" },
      { id: "frankfurt", label: "Frankfurt" },
      { id: "virginia", label: "Virginia" },
      { id: "oregon", label: "Oregon" },
      { id: "ohio", label: "Ohio" },
    ],
    guessUrl: (name) => `https://${name}.onrender.com`,
    async create(s) {
      if (!s.repo) throw new DeployApiError("Render builds from a GitHub repository, and none was given.", 400, "render");
      const owners = await call("/owners?limit=1");
      if (!owners.ok) fail("Could not read the Render workspace", owners);
      const ownerId = owners.data?.[0]?.owner?.id;
      if (typeof ownerId !== "string") throw new DeployApiError("Render returned no workspace for this API key.", 400, "render");
      const r = await call("/services", {
        body: {
          type: "web_service",
          name: s.name,
          ownerId,
          repo: s.repo.url,
          branch: s.repo.branch,
          autoDeployTrigger: "off", // Build_Core starts each deploy itself, so a push never builds twice
          envVars: s.env.map((v) => ({ key: v.key, value: v.value })),
          serviceDetails: { runtime: "docker", plan: RENDER_PLAN, region: s.region || "singapore", healthCheckPath: "/", envSpecificDetails: { dockerfilePath: "./Dockerfile" } },
        },
        timeoutMs: 60_000,
      });
      if (r.status === 409) throw new DeployApiError(`A Render service named "${s.name}" already exists. Pick another name.`, 409, "render", "name_taken");
      if (!r.ok) fail("Render could not create the service", r);
      const id = String(r.data?.service?.id ?? "");
      if (!id) throw new DeployApiError("Render created no service.", 502, "render");
      const url = typeof r.data?.service?.serviceDetails?.url === "string" ? r.data.service.serviceDetails.url : null;
      return { ref: { projectId: id, data: { ownerId } }, deploymentId: typeof r.data?.deployId === "string" ? r.data.deployId : null, state: "QUEUED", url };
    },
    async setEnv(ref, env) {
      for (const v of env) {
        const r = await call(`/services/${encodeURIComponent(ref.projectId)}/env-vars/${encodeURIComponent(v.key)}`, { method: "PUT", body: { value: v.value } });
        if (!r.ok) fail(`Render could not save ${v.key}`, r);
      }
    },
    async deploy(ref) {
      const r = await call(`/services/${encodeURIComponent(ref.projectId)}/deploys`, { body: { clearCache: "do_not_clear" } });
      if (!r.ok) fail("Render could not start the deploy", r);
      return { deploymentId: String(r.data?.id ?? ""), state: STATES[r.data?.status] ?? "QUEUED", url: null };
    },
    async status(ref, deploymentId) {
      const svc = await call(`/services/${encodeURIComponent(ref.projectId)}`);
      if (!svc.ok) fail("Could not read the Render service", svc);
      const url = typeof svc.data?.serviceDetails?.url === "string" ? svc.data.serviceDetails.url : null;
      const dash = typeof svc.data?.dashboardUrl === "string" ? svc.data.dashboardUrl : `https://dashboard.render.com/web/${encodeURIComponent(ref.projectId)}`;
      if (!deploymentId) return { state: "QUEUED", url, log: [], dashboardUrl: dash };
      const d = await call(`/services/${encodeURIComponent(ref.projectId)}/deploys/${encodeURIComponent(deploymentId)}`);
      if (!d.ok) fail("Could not read the Render deploy", d);
      const state = STATES[d.data?.status] ?? "BUILDING";
      return { state, url, log: state === "ERROR" ? ["The build failed. Open the deploy on Render (Events, then the failed deploy) for the build log."] : [], dashboardUrl: dash };
    },
    async addDomain(ref, domain) {
      const r = await call(`/services/${encodeURIComponent(ref.projectId)}/custom-domains`, { body: { name: domain } });
      if (!r.ok && r.status !== 409) fail(`Render could not add ${domain}`, r);
      const svc = await call(`/services/${encodeURIComponent(ref.projectId)}`);
      const host = typeof svc.data?.serviceDetails?.url === "string" ? new URL(svc.data.serviceDetails.url).host : "";
      const apex = domain.split(".").length === 2;
      return {
        name: domain,
        verified: false,
        configured: false,
        records: apex
          ? [{ type: "A", name: "@", value: "216.24.57.1", why: "points the domain to Render (Render's dashboard shows the same address under Custom Domains)" }]
          : [{ type: "CNAME", name: domain.split(".")[0], value: host, why: "points the subdomain to Render" }],
      };
    },
    async remove(ref) {
      const r = await call(`/services/${encodeURIComponent(ref.projectId)}`, { method: "DELETE" });
      return r.ok;
    },
  };
}
