// One-click deploy to Render, Railway, Heroku or DigitalOcean (lib/deploy/hosts), on the person's OWN accounts. The same steps as
// the Vercel flow (lib/deploy/service.ts), through the host's adapter:
//   1. the database: a new one on Neon, or theirs (any PostgreSQL URL) - first deploy only
//   2. hosts that build from GitHub: the project is pushed to a NEW repository in their GitHub account (later: one more commit)
//   3. the host creates the site with every setting and builds it; Build_Core follows the build
//   4. when it is live: the site's address is checked against the one it was built with (fixed + built again when different), then
//      the health check (home page, robots.txt, database)
//   5. a domain they own: added on the host, with the DNS records to set; "check again" opens https://<domain> itself.
// Tokens are used for the request that needs them and never stored.
import type { GenFile } from "@/lib/files";
import { DeployApiError, type Fetch } from "@/lib/deploy/http";
import { pushNewRepo, pushUpdate, type PushedRepo } from "@/lib/deploy/github";
import type { NeonClient, NeonRegion } from "@/lib/deploy/neon";
import { DEFAULT_REGION } from "@/lib/deploy/neon";
import type { HostAdapter, HostId, HostRef } from "@/lib/deploy/hosts/types";
import { cleanDomain, deployFiles, firstDeployEnv, healthCheck, redeployEnv } from "@/lib/deploy/plan";
import type { DeployRecord, DeployStore, DomainState } from "@/lib/deploy/service";

export type HostDeps = {
  store: DeployStore;
  host: HostAdapter;
  neon?: NeonClient | null;
  /** the person's GitHub token, for hosts that build from a repository */
  github?: { token: string; isPrivate: boolean; fetchFn?: Fetch } | null;
  trialKey?: () => Promise<{ url: string; token: string } | null>;
  fetchFn?: Fetch;
  now?: () => Date;
};

export type HostStartInput = {
  userId: string;
  historyId: string;
  files: GenFile[];
  projectName: string;
  region: string;
  neonRegion?: NeonRegion;
  adminEmail: string;
  ownKeys: { key: string; value: string }[];
  database?: { mode: "neon" } | { mode: "url"; url: string };
  dbEngine?: string;
};

const refOf = (r: DeployRecord): HostRef => ({ projectId: r.vercelProjectId, data: Object.fromEntries(Object.entries(r.hostData ?? {}).filter(([k]) => !k.startsWith("repo") && k !== "dbEngine" && k !== "plannedUrl")) });
const repoOf = (r: DeployRecord): { fullName: string; branch: string } | null => (r.hostData?.repoFullName ? { fullName: r.hostData.repoFullName, branch: r.hostData.repoBranch || "main" } : null);

export async function startHostDeploy(input: HostStartInput, deps: HostDeps): Promise<{ record: DeployRecord; adminPassword: string | null; firstDeploy: boolean; repo: PushedRepo | null }> {
  const files = deployFiles(input.files);
  const host = deps.host;
  const existing = await deps.store.find(input.userId, input.historyId);
  const trial = (await deps.trialKey?.().catch(() => null)) ?? null;

  // ---- a later deploy of the same site on the same host ----
  if (existing && existing.provider === host.id) {
    const ref = refOf(existing);
    const repo = repoOf(existing);
    if (host.needsRepo) {
      if (!repo || !deps.github) throw new DeployApiError("Paste your GitHub token: the new version goes to the site's repository first.", 400, "github");
      await pushUpdate({ token: deps.github.token, fullName: repo.fullName, branch: repo.branch, files, fetchFn: deps.github.fetchFn });
    }
    await host.setEnv(ref, redeployEnv({ siteUrl: existing.url ?? "", gateway: trial, own: input.ownKeys }).filter((v) => v.value));
    const d = await host.deploy(ref, files);
    const record = await deps.store.save({ ...existing, deploymentId: d.deploymentId ?? existing.deploymentId, status: d.state, error: null });
    return { record, adminPassword: null, firstDeploy: false, repo: null };
  }
  if (existing && existing.provider !== host.id) throw new DeployApiError(`This build is already deployed on ${existing.provider}. Deploy it there again, or build a copy for another host.`, 409, "vercel");

  // ---- first deploy ----
  const pasted = input.database?.mode === "url" ? input.database.url : null;
  if (!pasted && !deps.neon) throw new DeployApiError("A Neon API key is needed to create the site's database, or paste your own database URL.", 400, "neon");
  if (host.needsRepo && !deps.github) throw new DeployApiError("Paste your GitHub token: this host builds the site from a GitHub repository.", 400, "github");
  const db = pasted ? { projectId: null as string | null, databaseUrl: pasted } : await deps.neon!.createDatabase(input.projectName, input.neonRegion ?? DEFAULT_REGION);
  let created: HostRef | null = null;
  let repo: PushedRepo | null = null;
  try {
    if (host.needsRepo) repo = await pushNewRepo({ token: deps.github!.token, name: input.projectName, isPrivate: deps.github!.isPrivate, files, fetchFn: deps.github!.fetchFn });
    const planned = host.guessUrl(input.projectName) ?? "https://" + input.projectName + ".example";
    const { env, adminPassword } = firstDeployEnv({ databaseUrl: db.databaseUrl, adminEmail: input.adminEmail, siteUrl: planned, gateway: trial, own: input.ownKeys });
    const c = await host.create({ name: input.projectName, region: input.region, env, files, repo });
    created = c.ref;
    const record = await deps.store.save({
      userId: input.userId,
      historyId: input.historyId,
      projectName: input.projectName,
      provider: host.id,
      vercelProjectId: c.ref.projectId,
      hostData: { ...c.ref.data, ...(repo ? { repoFullName: repo.fullName, repoBranch: repo.branch, repoUrl: repo.url } : {}), plannedUrl: c.builtWithUrl ?? planned, dbEngine: input.dbEngine ?? "postgresql" },
      vercelTeamId: null,
      neonProjectId: db.projectId,
      region: input.region,
      deploymentId: c.deploymentId,
      url: c.url,
      status: c.state,
      health: null,
      domains: [],
      error: null,
    });
    return { record, adminPassword, firstDeploy: true, repo };
  } catch (e) {
    // nothing is live: remove what was made for it (never the person's own database; the repository keeps their code and stays)
    if (created) await host.remove(created).catch(() => false);
    if (deps.neon && db.projectId) await deps.neon.deleteDatabase(db.projectId).catch(() => false);
    throw e;
  }
}

export async function checkHostDeploy(userId: string, id: string, deps: HostDeps) {
  const rec = await deps.store.get(userId, id);
  if (!rec || rec.provider !== deps.host.id) throw new DeployApiError("This deployment was not found.", 404, "vercel");
  const ref = refOf(rec);
  const s = await deps.host.status(ref, rec.deploymentId);
  let next: DeployRecord = { ...rec, status: s.state, url: s.url ?? rec.url };
  let rebuilding = false;
  if (s.state === "ERROR" || s.state === "CANCELED") next = { ...next, error: s.log[0] ?? "The build failed." };
  if (s.state === "READY" && s.url) {
    const planned = rec.hostData?.plannedUrl ?? null;
    if (planned !== s.url) {
      // the host gave another address than the site was built with: fix the setting and build once more
      await deps.host.setEnv(ref, [{ key: "NEXT_PUBLIC_APP_URL", value: s.url }]);
      // hosts that take an upload (Heroku) know the address before the first build, so this only happens for repository builds
      if (!deps.host.needsRepo) throw new DeployApiError("The site's address changed: deploy again to build it with the new address.", 409, deps.host.id);
      const d = await deps.host.deploy(ref, []);
      next = { ...next, status: d.state, deploymentId: d.deploymentId ?? rec.deploymentId, hostData: { ...(rec.hostData ?? {}), plannedUrl: s.url } };
      rebuilding = true;
    } else {
      const health = await healthCheck(s.url, deps.fetchFn, rec.domains.filter((d) => d.configured).map((d) => d.name));
      next = { ...next, health, error: null };
    }
  }
  const record = await deps.store.save(next);
  return { record, state: s.state, buildLog: s.log, rebuilding, dashboardUrl: s.dashboardUrl };
}

export async function connectHostDomain(userId: string, id: string, rawDomain: unknown, deps: HostDeps): Promise<{ record: DeployRecord; domain: DomainState }> {
  const name = cleanDomain(rawDomain);
  if (!name) throw new DeployApiError("Enter a domain you own, like myclinic.in or shop.example.com.", 400, "vercel");
  const rec = await deps.store.get(userId, id);
  if (!rec || rec.provider !== deps.host.id) throw new DeployApiError("This deployment was not found.", 404, "vercel");
  if (rec.domains.length >= 5 && !rec.domains.some((d) => d.name === name)) throw new DeployApiError("A site can have at most 5 domains here.", 400, "vercel");
  const d = await deps.host.addDomain(refOf(rec), name);
  const domain: DomainState = { name, verified: d.verified, configured: d.configured, records: d.records, checkedAt: (deps.now ?? (() => new Date()))().toISOString() };
  const record = await deps.store.save({ ...rec, domains: [...rec.domains.filter((x) => x.name !== name), domain] });
  return { record, domain };
}

/** "Check again": does https://<domain> open the site now? (The host issues the certificate once DNS points to it.) */
export async function checkHostDomain(userId: string, id: string, rawDomain: unknown, deps: HostDeps): Promise<{ record: DeployRecord; domain: DomainState }> {
  const name = cleanDomain(rawDomain);
  const rec = await deps.store.get(userId, id);
  const old = rec?.domains.find((d) => d.name === name);
  if (!rec || !name || !old) throw new DeployApiError("This domain is not connected to the site.", 404, "vercel");
  const h = await healthCheck("https://" + name, deps.fetchFn, [name]);
  const works = h.checks[0]?.ok === true;
  const domain: DomainState = { ...old, verified: old.verified || works, configured: works, checkedAt: (deps.now ?? (() => new Date()))().toISOString() };
  const record = await deps.store.save({ ...rec, domains: rec.domains.map((d) => (d.name === name ? domain : d)) });
  return { record, domain };
}

export type { HostId };
