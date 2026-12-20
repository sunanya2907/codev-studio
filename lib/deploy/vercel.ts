// The person's own Vercel account, through Vercel's REST API (https://vercel.com/docs/rest-api):
//   POST /v11/projects                        create the site's project (Next.js, build command, function region)
//   GET  /v9/projects/{id}                    find it again on a later deploy
//   POST /v10/projects/{id}/env?upsert=true   environment variables (encrypted)
//   POST /v2/files                            upload each file once (by SHA1), then
//   POST /v13/deployments                     create a production deployment that references them
//   GET  /v13/deployments/{id}                its state (QUEUED -> BUILDING -> READY / ERROR)
//   GET  /v3/deployments/{id}/events          the end of the build log when it failed
//   POST /v10/projects/{id}/domains           connect a domain the person owns
//   GET  /v9/projects/{id}/domains/{domain}   + POST .../verify, GET /v6/domains/{domain}/config: is it verified / pointed here
import { createHash } from "node:crypto";
import { callJson, cleanMessage, DeployApiError, pool, type Fetch } from "@/lib/deploy/http";

/* eslint-disable @typescript-eslint/no-explicit-any -- Vercel's JSON is read field by field, every value is checked before use */

const API = "https://api.vercel.com";

export type VercelAuth = { token: string; teamId?: string | null };
export type EnvVar = { key: string; value: string };
export type DeploymentState = "QUEUED" | "INITIALIZING" | "BUILDING" | "READY" | "ERROR" | "CANCELED" | "BLOCKED";
export type DeploymentInfo = { id: string; state: DeploymentState; url: string | null; aliases: string[]; errorMessage: string | null; inspectorUrl: string | null };

const url = (path: string, auth: VercelAuth, extra: Record<string, string> = {}) => {
  const u = new URL(API + path);
  if (auth.teamId) u.searchParams.set("teamId", auth.teamId);
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  return u.toString();
};

function fail(what: string, r: { status: number; data: any }): never {
  const raw = r.data?.error?.message ?? r.data?.message;
  const code = typeof r.data?.error?.code === "string" ? r.data.error.code : undefined;
  const msg =
    r.status === 401 || r.status === 403
      ? "Vercel did not accept this token (wrong, expired, or not allowed for this team). Create a new token at vercel.com/account/tokens."
      : r.status === 429
        ? "Vercel is rate limiting this account. Wait a minute and try again."
        : `${what}: ${cleanMessage(raw) || "Vercel error " + r.status}`;
  throw new DeployApiError(msg, r.status, "vercel", code);
}

export function vercelClient(auth: VercelAuth, fetchFn: Fetch = fetch) {
  const call = (path: string, init?: Parameters<typeof callJson>[3], extra?: Record<string, string>) => callJson<any>(fetchFn, url(path, auth, extra), auth.token, init);

  return {
    /** Who the token belongs to (also proves it works). */
    async whoAmI(): Promise<{ username: string }> {
      const r = await call("/v2/user");
      if (!r.ok) fail("Could not read the Vercel account", r);
      return { username: String(r.data?.user?.username ?? r.data?.user?.email ?? "your account") };
    },

    async findProject(idOrName: string): Promise<{ id: string; name: string } | null> {
      const r = await call(`/v9/projects/${encodeURIComponent(idOrName)}`);
      if (r.status === 404) return null;
      if (!r.ok) fail("Could not read the Vercel project", r);
      return { id: String(r.data.id), name: String(r.data.name) };
    },

    async createProject(name: string, region: string): Promise<{ id: string; name: string }> {
      const r = await call("/v11/projects", {
        body: { name, framework: "nextjs", buildCommand: "npm run vercel-build", installCommand: "npm install", serverlessFunctionRegion: region },
      });
      if (r.status === 409) throw new DeployApiError(`A Vercel project named "${name}" already exists in this account. Pick another name.`, 409, "vercel", "name_taken");
      if (!r.ok) fail("Vercel could not create the project", r);
      return { id: String(r.data.id), name: String(r.data.name ?? name) };
    },

    /** Best effort: removes a project that was created for a deploy that could not start. Never throws. */
    async deleteProject(projectId: string): Promise<boolean> {
      const r = await call(`/v9/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
      return r.ok;
    },

    /** Sets (or replaces) encrypted environment variables for production and preview builds. */
    async setEnv(projectId: string, vars: EnvVar[]): Promise<void> {
      if (!vars.length) return;
      const body = vars.map((v) => ({ key: v.key, value: v.value, type: "encrypted", target: ["production", "preview"] }));
      const r = await call(`/v10/projects/${encodeURIComponent(projectId)}/env`, { body }, { upsert: "true" });
      if (!r.ok) fail("Vercel could not save the settings", r);
      const failed = Array.isArray(r.data?.failed) ? r.data.failed : [];
      if (failed.length) throw new DeployApiError(`Vercel could not save ${failed.length} setting(s): ${cleanMessage(failed[0]?.error?.message)}`, 400, "vercel");
    },

    /** Uploads every file (Vercel skips the ones it already has) and returns the references for the deployment. */
    async uploadFiles(files: { path: string; content: string }[]): Promise<{ file: string; sha: string; size: number }[]> {
      return pool(files, 8, async (f) => {
        const bytes = Buffer.from(f.content, "utf8");
        const sha = createHash("sha1").update(bytes).digest("hex");
        const send = () => call("/v2/files", { raw: new Uint8Array(bytes), headers: { "Content-Type": "application/octet-stream", "x-vercel-digest": sha }, timeoutMs: 60_000 });
        let r = await send();
        if (!r.ok && r.status >= 500) r = await send(); // one retry when Vercel itself had a problem
        if (!r.ok) fail(`Vercel could not take the file ${f.path}`, r);
        return { file: f.path, sha, size: bytes.length };
      });
    },

    async deploy(projectName: string, projectId: string, files: { file: string; sha: string; size: number }[]): Promise<DeploymentInfo> {
      const r = await call(
        "/v13/deployments",
        {
          body: {
            name: projectName,
            project: projectId,
            target: "production",
            files,
            projectSettings: { framework: "nextjs", buildCommand: "npm run vercel-build", installCommand: "npm install", nodeVersion: "22.x" },
          },
          timeoutMs: 60_000,
        },
        { skipAutoDetectionConfirmation: "1", forceNew: "1" }
      );
      if (!r.ok) fail("Vercel could not start the deployment", r);
      return deploymentInfo(r.data);
    },

    /** Builds an existing deployment again (after a setting changed, e.g. the site's address). */
    async redeploy(projectName: string, deploymentId: string): Promise<DeploymentInfo> {
      const r = await call("/v13/deployments", { body: { name: projectName, deploymentId, target: "production" } }, { forceNew: "1" });
      if (!r.ok) fail("Vercel could not start the new build", r);
      return deploymentInfo(r.data);
    },

    async getDeployment(id: string): Promise<DeploymentInfo> {
      const r = await call(`/v13/deployments/${encodeURIComponent(id)}`);
      if (!r.ok) fail("Could not read the deployment", r);
      return deploymentInfo(r.data);
    },

    /** The last lines of the build log (to show why a build failed). Never throws. */
    async buildLogTail(id: string, lines = 25): Promise<string[]> {
      const r = await call(`/v3/deployments/${encodeURIComponent(id)}/events`, undefined, { limit: "-1" });
      if (!r.ok || !Array.isArray(r.data)) return [];
      return r.data
        .map((e: any) => (typeof e?.text === "string" ? e.text : typeof e?.payload?.text === "string" ? e.payload.text : ""))
        .filter((t: string) => t.trim())
        .slice(-lines)
        .map((t: string) => cleanMessage(t));
    },

    async addDomain(projectId: string, name: string, redirect?: string): Promise<DomainStatus> {
      const r = await call(`/v10/projects/${encodeURIComponent(projectId)}/domains`, { body: redirect ? { name, redirect, redirectStatusCode: 308 } : { name } });
      if (r.status === 409 || r.data?.error?.code === "domain_already_in_use") throw new DeployApiError(`${name} is already used by another Vercel project or account. Remove it there first.`, 409, "vercel", "domain_taken");
      if (!r.ok && r.data?.error?.code !== "domain_already_exists") fail(`Vercel could not add ${name}`, r);
      return this.domainStatus(projectId, name);
    },

    async domainStatus(projectId: string, name: string): Promise<DomainStatus> {
      const d = await call(`/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}`);
      if (!d.ok) fail(`Could not read ${name}`, d);
      let verified = d.data?.verified === true;
      let verification: VerificationRecord[] = Array.isArray(d.data?.verification) ? d.data.verification.map(verificationRecord).filter(Boolean) : [];
      if (!verified) {
        const v = await call(`/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}/verify`, { method: "POST", body: {} });
        if (v.ok && v.data?.verified === true) {
          verified = true;
          verification = [];
        }
      }
      const c = await call(`/v6/domains/${encodeURIComponent(name)}/config`, undefined, { projectIdOrName: projectId });
      const misconfigured = c.ok ? c.data?.misconfigured === true || c.data?.misconfigured === "true" : true;
      const ipv4 = firstRanked(c.data?.recommendedIPv4);
      const cname = firstRanked(c.data?.recommendedCNAME);
      return { name, verified, misconfigured, verification, recommendedIPv4: Array.isArray(ipv4) ? String(ipv4[0] ?? "") : String(ipv4 ?? ""), recommendedCNAME: typeof cname === "string" ? cname : "" };
    },
  };
}

export type VercelClient = ReturnType<typeof vercelClient>;
export type VerificationRecord = { type: string; domain: string; value: string };
export type DomainStatus = { name: string; verified: boolean; misconfigured: boolean; verification: VerificationRecord[]; recommendedIPv4: string; recommendedCNAME: string };

function verificationRecord(v: any): VerificationRecord | null {
  return typeof v?.type === "string" && typeof v?.domain === "string" && typeof v?.value === "string" ? { type: v.type, domain: v.domain, value: v.value } : null;
}
function firstRanked(list: any): unknown {
  if (!Array.isArray(list) || !list.length) return null;
  const sorted = [...list].sort((a, b) => Number(a?.rank ?? 99) - Number(b?.rank ?? 99));
  return sorted[0]?.value ?? null;
}

const STATES: DeploymentState[] = ["QUEUED", "INITIALIZING", "BUILDING", "READY", "ERROR", "CANCELED", "BLOCKED"];
export function deploymentInfo(d: any): DeploymentInfo {
  const state = STATES.includes(d?.readyState) ? d.readyState : STATES.includes(d?.status) ? d.status : "QUEUED";
  const aliases = (Array.isArray(d?.alias) ? d.alias : []).filter((a: unknown): a is string => typeof a === "string");
  return {
    id: String(d?.id ?? ""),
    state,
    url: typeof d?.url === "string" ? d.url : null,
    aliases,
    errorMessage: typeof d?.errorMessage === "string" ? cleanMessage(d.errorMessage) : null,
    inspectorUrl: typeof d?.inspectorUrl === "string" && d.inspectorUrl.startsWith("https://vercel.com/") ? d.inspectorUrl : null,
  };
}
