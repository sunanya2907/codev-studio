// One-click deploy of a generated website to the person's OWN accounts (Phase 3):
//   1. a PostgreSQL database in their Neon account (first deploy only),
//   2. a Vercel project in their Vercel account with every setting the site needs (database, session secret, admin, address,
//      Build_Core trial key, and any provider keys they add),
//   3. a production deployment of exactly the files Export ZIP has; Vercel runs `npm run vercel-build` (schema push, admin
//      account, next build),
//   4. status checks until it is live, then a health check of the live site (home page, robots.txt, database),
//   5. optionally a domain they own, with the DNS records to add and a re-check.
// The person's Vercel token and Neon key are used for the request that needs them and never stored (like Push to GitHub).
// Network and storage come in through `deps`, so tests/deploy.test.ts runs all of it against fakes.
import type { GenFile } from "@/lib/files";
import { DeployApiError, type Fetch } from "@/lib/deploy/http";
import { DEFAULT_REGION, NEON_REGIONS, type NeonClient, type NeonRegion } from "@/lib/deploy/neon";
import type { DeploymentInfo, DomainStatus, VercelClient } from "@/lib/deploy/vercel";
import { cleanDomain, deployFiles, dnsRecords, expectedUrl, firstDeployEnv, healthCheck, productionUrl, redeployEnv, type DnsRecord, type Health } from "@/lib/deploy/plan";

export type DeployRecord = {
  id: string;
  userId: string;
  historyId: string;
  projectName: string;
  /** vercel (lib/deploy/service.ts) or a host of lib/deploy/hosts */
  provider?: string;
  /** the host's project / service / app id */
  vercelProjectId: string;
  /** other ids the host needs, and the repository it builds from */
  hostData?: Record<string, string> | null;
  vercelTeamId: string | null;
  neonProjectId: string | null;
  region: string;
  deploymentId: string | null;
  url: string | null;
  status: string;
  health: Health | null;
  domains: DomainState[];
  error: string | null;
  updatedAt?: Date;
};
export type DomainState = { name: string; verified: boolean; configured: boolean; records: DnsRecord[]; checkedAt: string };

export interface DeployStore {
  find(userId: string, historyId: string): Promise<DeployRecord | null>;
  get(userId: string, id: string): Promise<DeployRecord | null>;
  /** Insert or update (by userId + historyId); returns the stored record with its id. */
  save(rec: Omit<DeployRecord, "id"> & { id?: string }): Promise<DeployRecord>;
}

export type DeployDeps = {
  store: DeployStore;
  vercel: VercelClient;
  neon?: NeonClient | null; // only needed for a first deploy
  /** a fresh Build_Core trial key for the site (null when none could be issued) */
  trialKey?: () => Promise<{ url: string; token: string } | null>;
  fetchFn?: Fetch; // health check
  now?: () => Date;
};

export type StartInput = {
  userId: string;
  historyId: string;
  files: GenFile[];
  projectName: string;
  region?: NeonRegion;
  teamId?: string | null;
  adminEmail: string;
  ownKeys: { key: string; value: string }[];
  /** the site's database: created on Neon (default), or any PostgreSQL the person pasted (checked with checkPostgresUrl) */
  database?: { mode: "neon" } | { mode: "url"; url: string };
  /** the database kind of a pasted URL (lib/db-engines.ts); kept so later deploys convert the code the same way */
  dbEngine?: string;
};

export type StartResult = { record: DeployRecord; adminPassword: string | null; firstDeploy: boolean };

/** Starts a deploy. The first one creates the database and the project; later ones reuse them and only update the code. */
export async function startDeploy(input: StartInput, deps: DeployDeps): Promise<StartResult> {
  const files = deployFiles(input.files);
  const existing = await deps.store.find(input.userId, input.historyId);
  const trial = (await deps.trialKey?.().catch(() => null)) ?? null;

  if (existing && (existing.provider ?? "vercel") !== "vercel") throw new DeployApiError(`This build is already deployed on ${existing.provider}. Deploy it there again.`, 409, "vercel");
  // ---- a later deploy of the same site: same project, same database ----
  if (existing && (await deps.vercel.findProject(existing.vercelProjectId))) {
    const siteUrl = existing.url ?? expectedUrl(existing.projectName);
    await deps.vercel.setEnv(existing.vercelProjectId, redeployEnv({ siteUrl, gateway: trial, own: input.ownKeys }));
    const refs = await deps.vercel.uploadFiles(files.map((f) => ({ path: f.path, content: f.content })));
    const d = await deps.vercel.deploy(existing.projectName, existing.vercelProjectId, refs);
    const record = await deps.store.save({ ...existing, deploymentId: d.id, status: d.state, error: null });
    return { record, adminPassword: null, firstDeploy: false };
  }

  // ---- first deploy ----
  const pasted = input.database?.mode === "url" ? input.database.url : null;
  if (!pasted && !deps.neon) throw new DeployApiError("A Neon API key is needed for the first deploy (it creates the site's database), or paste your own database URL.", 400, "neon");
  const neon = pasted ? null : deps.neon!;
  const region: NeonRegion = input.region ?? DEFAULT_REGION;
  const project = await deps.vercel.createProject(input.projectName, NEON_REGIONS[region].vercel);
  let db: { projectId: string | null; databaseUrl: string };
  try {
    db = pasted ? { projectId: null, databaseUrl: pasted } : await neon!.createDatabase(input.projectName, region);
  } catch (e) {
    await deps.vercel.deleteProject(project.id).catch(() => false); // no empty project left in the person's Vercel account
    throw e;
  }
  const siteUrl = expectedUrl(project.name);
  try {
    const { env, adminPassword } = firstDeployEnv({ databaseUrl: db.databaseUrl, adminEmail: input.adminEmail, siteUrl, gateway: trial, own: input.ownKeys });
    await deps.vercel.setEnv(project.id, env);
    const refs = await deps.vercel.uploadFiles(files.map((f) => ({ path: f.path, content: f.content })));
    const d = await deps.vercel.deploy(project.name, project.id, refs);
    const record = await deps.store.save({
      ...(existing ? { id: existing.id } : {}),
      userId: input.userId,
      historyId: input.historyId,
      projectName: project.name,
      provider: "vercel",
      vercelProjectId: project.id,
      hostData: { dbEngine: input.dbEngine ?? "postgresql" },
      vercelTeamId: input.teamId ?? null,
      neonProjectId: db.projectId,
      region,
      deploymentId: d.id,
      url: siteUrl,
      status: d.state,
      health: null,
      domains: [],
      error: null,
    });
    return { record, adminPassword, firstDeploy: true };
  } catch (e) {
    // nothing was deployed: do not leave an empty database and project behind in the person's accounts
    if (neon && db.projectId) await neon.deleteDatabase(db.projectId).catch(() => false); // never the person's own database
    await deps.vercel.deleteProject(project.id).catch(() => false);
    throw e;
  }
}

export type StatusResult = { record: DeployRecord; deployment: DeploymentInfo; buildLog: string[]; rebuilding: boolean };

/**
 * Where the deploy is. When it is live: checks that the site's address matches the one it was built with (when Vercel gave the
 * project another address, the address setting is fixed and the site is built once more), then runs the health check.
 */
export async function checkDeploy(userId: string, id: string, deps: DeployDeps): Promise<StatusResult> {
  const rec = await deps.store.get(userId, id);
  if (!rec || !rec.deploymentId) throw new DeployApiError("This deployment was not found.", 404, "vercel");
  const d = await deps.vercel.getDeployment(rec.deploymentId);
  let next: DeployRecord = { ...rec, status: d.state };
  let buildLog: string[] = [];
  let rebuilding = false;

  if (d.state === "ERROR" || d.state === "CANCELED") {
    buildLog = await deps.vercel.buildLogTail(d.id);
    next = { ...next, error: d.errorMessage ?? "The build failed. See the build log." };
  } else if (d.state === "READY") {
    const live = productionUrl(d.aliases, d.url);
    if (live && rec.url && live !== rec.url) {
      // Vercel gave the project another address than <name>.vercel.app (the name was taken elsewhere): the site's links,
      // sitemap and payment returns must use the real one, so the setting is fixed and the site is built once more.
      await deps.vercel.setEnv(rec.vercelProjectId, [{ key: "NEXT_PUBLIC_APP_URL", value: live }]);
      const again = await deps.vercel.redeploy(rec.projectName, d.id);
      next = { ...next, url: live, deploymentId: again.id, status: again.state };
      rebuilding = true;
    } else {
      const url = live ?? rec.url;
      const health = url ? await healthCheck(url, deps.fetchFn, rec.domains.filter((x) => x.verified && x.configured).map((x) => x.name)) : null;
      next = { ...next, url, health, error: null };
    }
  }
  const record = await deps.store.save(next);
  return { record, deployment: d, buildLog, rebuilding };
}

function domainState(s: DomainStatus, now: Date): DomainState {
  return { name: s.name, verified: s.verified, configured: !s.misconfigured, records: dnsRecords(s), checkedAt: now.toISOString() };
}

/** Connects a domain the person owns (and www. as a redirect for an apex domain). Nothing is bought. */
export async function connectDomain(userId: string, id: string, rawDomain: unknown, deps: DeployDeps): Promise<{ record: DeployRecord; domain: DomainState }> {
  const name = cleanDomain(rawDomain);
  if (!name) throw new DeployApiError("Enter a domain you own, like myclinic.in or shop.example.com.", 400, "vercel");
  const rec = await deps.store.get(userId, id);
  if (!rec) throw new DeployApiError("This deployment was not found.", 404, "vercel");
  if (rec.domains.length >= 5 && !rec.domains.some((d) => d.name === name)) throw new DeployApiError("A site can have at most 5 domains here.", 400, "vercel");
  const status = await deps.vercel.addDomain(rec.vercelProjectId, name);
  const now = (deps.now ?? (() => new Date()))();
  const state = domainState(status, now);
  if (!name.startsWith("www.") && name.split(".").length >= 2 && state.records.some((r) => r.type === "A")) {
    await deps.vercel.addDomain(rec.vercelProjectId, "www." + name, name).catch(() => null); // www.example.com -> example.com
  }
  const domains = [...rec.domains.filter((d) => d.name !== name), state];
  const record = await deps.store.save({ ...rec, domains });
  return { record, domain: state };
}

/** Checks a connected domain again (after the person changed their DNS). */
export async function checkDomain(userId: string, id: string, rawDomain: unknown, deps: DeployDeps): Promise<{ record: DeployRecord; domain: DomainState }> {
  const name = cleanDomain(rawDomain);
  const rec = await deps.store.get(userId, id);
  if (!rec || !name || !rec.domains.some((d) => d.name === name)) throw new DeployApiError("This domain is not connected to the site.", 404, "vercel");
  const now = (deps.now ?? (() => new Date()))();
  const state = domainState(await deps.vercel.domainStatus(rec.vercelProjectId, name), now);
  const record = await deps.store.save({ ...rec, domains: rec.domains.map((d) => (d.name === name ? state : d)) });
  return { record, domain: state };
}

/** What the browser may see of a deployment: no ids of the person's other services beyond what the UI needs. */
export function publicView(r: DeployRecord) {
  return { id: r.id, historyId: r.historyId, provider: r.provider ?? "vercel", repo: r.hostData?.repoUrl ?? null, projectName: r.projectName, region: r.region, url: r.url, status: r.status, health: r.health, domains: r.domains, error: r.error, teamId: r.vercelTeamId, updatedAt: r.updatedAt ?? null };
}
