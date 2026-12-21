// DigitalOcean App Platform (REST API v2, https://docs.digitalocean.com/reference/api/): builds from the person's GitHub repository
// with the project's Dockerfile.
//   POST /v2/apps                    an app from a spec: GitHub repo + branch, Dockerfile, port 3000, region, settings (secrets)
//   GET  /v2/apps/{id}               its address (live_url)
//   GET  /v2/apps/{id}/deployments   the latest deployment and its phase
//   PUT  /v2/apps/{id}               a changed spec (settings, domains): DigitalOcean deploys it
//   POST /v2/apps/{id}/deployments   build and start again
// DigitalOcean must be allowed to read the repository (link GitHub in DigitalOcean once). Paid by the person (from about $5/month).
import { callJson, cleanMessage, DeployApiError, type Fetch } from "@/lib/deploy/http";
import type { EnvVar, HostAdapter, HostRef, HostState } from "@/lib/deploy/hosts/types";

/* eslint-disable @typescript-eslint/no-explicit-any -- DigitalOcean's JSON is read field by field */

const API = "https://api.digitalocean.com/v2";
export const DO_INSTANCE = "apps-s-1vcpu-0.5gb";

function fail(what: string, r: { status: number; data: any }): never {
  const raw = String(r.data?.message ?? "");
  const msg =
    r.status === 401 || r.status === 403
      ? "DigitalOcean did not accept this token. Create a personal access token with write access (API, Tokens)."
      : /github|repo|source/i.test(raw) && r.status < 500
        ? "DigitalOcean cannot read the GitHub repository. In DigitalOcean (Apps, Create App) link your GitHub account and allow this repository, then try again."
        : `${what}: ${cleanMessage(raw) || "DigitalOcean error " + r.status}`;
  throw new DeployApiError(msg, r.status, "digitalocean");
}

const PHASES: Record<string, HostState> = {
  UNKNOWN: "QUEUED",
  PENDING_BUILD: "QUEUED",
  BUILDING: "BUILDING",
  PENDING_DEPLOY: "BUILDING",
  DEPLOYING: "BUILDING",
  ACTIVE: "READY",
  SUPERSEDED: "CANCELED",
  ERROR: "ERROR",
  CANCELED: "CANCELED",
};

const envs = (env: EnvVar[]) => env.map((v) => ({ key: v.key, value: v.value, scope: "RUN_AND_BUILD_TIME", type: "SECRET" }));

export function digitalOceanHost(token: string, fetchFn: Fetch = fetch): HostAdapter {
  const call = (path: string, init?: Parameters<typeof callJson>[3]) => callJson<any>(fetchFn, API + path, token, init);
  const getSpec = async (ref: HostRef) => {
    const r = await call(`/apps/${encodeURIComponent(ref.projectId)}`);
    if (!r.ok || !r.data?.app?.spec) fail("Could not read the DigitalOcean app", r);
    return r.data.app as any;
  };
  return {
    id: "digitalocean",
    needsRepo: true,
    regions: [
      { id: "blr", label: "Bangalore (India)" },
      { id: "sgp", label: "Singapore" },
      { id: "fra", label: "Frankfurt" },
      { id: "lon", label: "London" },
      { id: "nyc", label: "New York" },
      { id: "sfo", label: "San Francisco" },
    ],
    guessUrl: () => null, // known after the first deployment (live_url)
    async create(s) {
      if (!s.repo) throw new DeployApiError("DigitalOcean builds from a GitHub repository, and none was given.", 400, "digitalocean");
      const spec = {
        name: s.name,
        region: s.region || "blr",
        services: [
          {
            name: "web",
            github: { repo: s.repo.fullName, branch: s.repo.branch, deploy_on_push: false },
            dockerfile_path: "Dockerfile",
            http_port: 3000,
            instance_count: 1,
            instance_size_slug: DO_INSTANCE,
            envs: envs(s.env),
          },
        ],
      };
      const r = await call("/apps", { body: { spec }, timeoutMs: 60_000 });
      if (r.status === 409 || /already exists|name.*taken/i.test(String(r.data?.message))) throw new DeployApiError(`A DigitalOcean app named "${s.name}" already exists. Pick another name.`, 409, "digitalocean", "name_taken");
      if (!r.ok) fail("DigitalOcean could not create the app", r);
      const id = String(r.data?.app?.id ?? "");
      if (!id) throw new DeployApiError("DigitalOcean created no app.", 502, "digitalocean");
      const dep = r.data?.app?.pending_deployment?.id ?? r.data?.app?.in_progress_deployment?.id ?? null;
      return { ref: { projectId: id, data: {} }, deploymentId: typeof dep === "string" ? dep : null, state: "QUEUED", url: typeof r.data?.app?.live_url === "string" ? r.data.app.live_url : null };
    },
    async setEnv(ref, env) {
      const app = await getSpec(ref);
      const spec = app.spec;
      const svc = spec.services?.find((x: any) => x?.name === "web") ?? spec.services?.[0];
      if (!svc) throw new DeployApiError("The DigitalOcean app has no web service.", 400, "digitalocean");
      const keep = (svc.envs ?? []).filter((e: any) => !env.some((v) => v.key === e?.key));
      svc.envs = [...keep, ...envs(env)];
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}`, { method: "PUT", body: { spec } });
      if (!r.ok) fail("DigitalOcean could not save the settings", r);
    },
    async deploy(ref) {
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}/deployments`, { body: { force_build: true } });
      if (!r.ok) fail("DigitalOcean could not start the deployment", r);
      return { deploymentId: typeof r.data?.deployment?.id === "string" ? r.data.deployment.id : null, state: PHASES[r.data?.deployment?.phase] ?? "QUEUED", url: null };
    },
    async status(ref) {
      const app = await getSpec(ref);
      const d = await call(`/apps/${encodeURIComponent(ref.projectId)}/deployments?per_page=1`);
      const latest = d.data?.deployments?.[0];
      const state = latest ? (PHASES[latest.phase] ?? "BUILDING") : "QUEUED";
      return {
        state,
        url: typeof app.live_url === "string" ? app.live_url.replace(/\/+$/, "") : null,
        log: state === "ERROR" ? ["The build or the start failed. Open the deployment on DigitalOcean (Activity) for the logs."] : [],
        dashboardUrl: `https://cloud.digitalocean.com/apps/${encodeURIComponent(ref.projectId)}`,
      };
    },
    async addDomain(ref, domain) {
      const app = await getSpec(ref);
      const spec = app.spec;
      spec.domains = [...(spec.domains ?? []).filter((x: any) => x?.domain !== domain), { domain, type: (spec.domains ?? []).length ? "ALIAS" : "PRIMARY" }];
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}`, { method: "PUT", body: { spec } });
      if (!r.ok) fail(`DigitalOcean could not add ${domain}`, r);
      const host = typeof app.default_ingress === "string" ? new URL(app.default_ingress).host : typeof app.live_url === "string" ? new URL(app.live_url).host : "";
      const apex = domain.split(".").length === 2;
      return {
        name: domain,
        verified: false,
        configured: false,
        records: host ? [{ type: "CNAME", name: apex ? "@" : domain.split(".")[0], value: host, why: apex ? "points the domain to DigitalOcean (the bare domain needs CNAME flattening / ALIAS at your DNS provider, or DigitalOcean's nameservers)" : "points the subdomain to DigitalOcean" }] : [],
      };
    },
    async remove(ref) {
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}`, { method: "DELETE" });
      return r.ok;
    },
  };
}
