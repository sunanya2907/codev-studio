// Heroku (Platform API v3, https://devcenter.heroku.com/articles/platform-api-reference): no GitHub needed, the code is uploaded.
//   POST /apps                              create the app (name, region)
//   PATCH /apps/{id}/config-vars            settings
//   POST /sources -> PUT put_url            upload the project as .tar.gz
//   POST /apps/{id}/builds                  build it (Node.js buildpack: npm run build; the Procfile starts it and creates the tables)
//   GET  /apps/{id}/builds/{build}          pending / succeeded / failed
//   POST /apps/{id}/domains                 a domain the person owns -> the DNS target Heroku gives
// Heroku has no free plan: the person's account needs a payment method (Eco or Basic dynos).
import { callJson, cleanMessage, DeployApiError, type Fetch } from "@/lib/deploy/http";
import { tarGz } from "@/lib/deploy/tar";
import type { HostAdapter, HostRef, HostState } from "@/lib/deploy/hosts/types";

/* eslint-disable @typescript-eslint/no-explicit-any -- Heroku's JSON is read field by field */

const API = "https://api.heroku.com";
const HEADERS = { Accept: "application/vnd.heroku+json; version=3" };

function fail(what: string, r: { status: number; data: any }): never {
  const msg =
    r.status === 401 || r.status === 403
      ? "Heroku did not accept this API key. Create one in Heroku: Account settings, API Key (or an authorization)."
      : r.status === 402 || /verif|payment/i.test(String(r.data?.message))
        ? "Heroku needs a payment method on your account before it creates apps (Heroku has no free plan)."
        : `${what}: ${cleanMessage(r.data?.message) || "Heroku error " + r.status}`;
  throw new DeployApiError(msg, r.status, "heroku");
}

const STATE: Record<string, HostState> = { pending: "BUILDING", succeeded: "READY", failed: "ERROR" };

export function herokuHost(token: string, fetchFn: Fetch = fetch): HostAdapter {
  const call = (path: string, init: Parameters<typeof callJson>[3] = {}) => callJson<any>(fetchFn, API + path, token, { ...init, headers: { ...HEADERS, ...(init.headers ?? {}) } });

  const build = async (ref: HostRef, files: { path: string; content: string }[]) => {
    const src = await call("/sources", { method: "POST", body: {} });
    if (!src.ok || typeof src.data?.source_blob?.put_url !== "string") fail("Heroku could not take the code", src);
    const put = await fetchFn(src.data.source_blob.put_url, { method: "PUT", body: new Uint8Array(tarGz(files)), headers: { "Content-Type": "" }, signal: AbortSignal.timeout(120_000) }).catch(() => null);
    if (!put?.ok) throw new DeployApiError("Uploading the code to Heroku failed. Please try again.", 502, "heroku");
    const b = await call(`/apps/${encodeURIComponent(ref.projectId)}/builds`, { body: { source_blob: { url: src.data.source_blob.get_url, version: "build-core" } }, timeoutMs: 60_000 });
    if (!b.ok) fail("Heroku could not start the build", b);
    return { deploymentId: String(b.data.id), state: STATE[b.data.status] ?? "BUILDING" };
  };

  return {
    id: "heroku",
    needsRepo: false,
    regions: [
      { id: "eu", label: "Europe (closest to India on the common plans)" },
      { id: "us", label: "United States" },
    ],
    guessUrl: () => null, // Heroku adds a random suffix: the address comes back from create()
    async create(s) {
      const app = await call("/apps", { body: { name: s.name, region: s.region || "eu" } });
      if (app.status === 422 && /taken|already/i.test(String(app.data?.message))) throw new DeployApiError(`The Heroku app name "${s.name}" is taken. Pick another name.`, 409, "heroku", "name_taken");
      if (!app.ok) fail("Heroku could not create the app", app);
      const ref: HostRef = { projectId: String(app.data.id), data: { appName: String(app.data.name) } };
      const url = typeof app.data.web_url === "string" ? app.data.web_url.replace(/\/+$/, "") : null;
      // the address is known now, before the first build
      const env = s.env.map((v) => (v.key === "NEXT_PUBLIC_APP_URL" && url ? { ...v, value: url } : v));
      await this.setEnv(ref, env);
      const d = await build(ref, s.files);
      return { ref, ...d, url, builtWithUrl: url };
    },
    async setEnv(ref, env) {
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}/config-vars`, { method: "PATCH", body: Object.fromEntries(env.map((v) => [v.key, v.value])) });
      if (!r.ok) fail("Heroku could not save the settings", r);
    },
    async deploy(ref, files) {
      return { ...(await build(ref, files)), url: null };
    },
    async status(ref, deploymentId) {
      const app = await call(`/apps/${encodeURIComponent(ref.projectId)}`);
      const url = typeof app.data?.web_url === "string" ? app.data.web_url.replace(/\/+$/, "") : null;
      if (!deploymentId) return { state: "QUEUED", url, log: [], dashboardUrl: null };
      const b = await call(`/apps/${encodeURIComponent(ref.projectId)}/builds/${encodeURIComponent(deploymentId)}`);
      if (!b.ok) fail("Could not read the build", b);
      const dash = `https://dashboard.heroku.com/apps/${encodeURIComponent(ref.data.appName ?? ref.projectId)}/activity`;
      return { state: STATE[b.data?.status] ?? "BUILDING", url, log: b.data?.status === "failed" ? ["The build failed. Open the build log on Heroku (Activity) for the details."] : [], dashboardUrl: dash };
    },
    async addDomain(ref, domain) {
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}/domains`, { body: { hostname: domain, sni_endpoint: null } });
      if (!r.ok && r.status !== 422) fail(`Heroku could not add ${domain}`, r);
      const target = typeof r.data?.cname === "string" ? r.data.cname : "";
      const apex = domain.split(".").length === 2;
      return {
        name: domain,
        verified: r.ok,
        configured: false,
        records: target ? [{ type: "CNAME", name: apex ? "@" : domain.split(".")[0], value: target, why: apex ? "points the domain to Heroku (your DNS provider must allow ALIAS/ANAME or CNAME flattening on the bare domain)" : "points the subdomain to Heroku" }] : [],
      };
    },
    async remove(ref) {
      const r = await call(`/apps/${encodeURIComponent(ref.projectId)}`, { method: "DELETE" });
      return r.ok;
    },
  };
}
