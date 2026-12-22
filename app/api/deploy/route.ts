import { db } from "@/lib/db";
import { documentsOfBuild, withDocuments } from "@/lib/docs";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { logActivity } from "@/lib/activity";
import { assembleProject } from "@/lib/project";
import { issueTrialToken, publicOrigin } from "@/lib/gateway";
import { neonClient, isNeonRegion, DEFAULT_REGION } from "@/lib/deploy/neon";
import { cleanSiteKeys, optionalSiteKeys, projectNameError, suggestProjectName } from "@/lib/deploy/plan";
import { NEON_REGIONS } from "@/lib/deploy/neon";
import { publicView, startDeploy } from "@/lib/deploy/service";
import { isDbEngine, type DbEngine } from "@/lib/db-engines";
import { dbDeployStore } from "@/lib/deploy/store-db";
import { databaseFrom, deployer, failure, filesFor, json, neonKeyFrom, readBody, tokenFrom, vercelAuthFrom, vercelFor } from "@/lib/deploy/route-helpers";
import { hostAdapter, HOST_IDS, isHostId } from "@/lib/deploy/hosts";
import { startHostDeploy } from "@/lib/deploy/host-service";

// One-click deploy to the person's OWN Vercel + Neon accounts (lib/deploy/service.ts). Their tokens are used for this request
// only, never saved or logged. GET: the saved deployment of a build (no secrets). POST: deploy (first time or again).
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await deployer();
  if (!who.ok) return who.res;
  const historyId = new URL(req.url).searchParams.get("historyId") || "";
  if (!historyId) return json({ error: "Missing build id." }, 400);
  const rec = await dbDeployStore.find(who.userId, historyId);
  return json({ deployment: rec ? publicView(rec) : null, optionalKeys: optionalSiteKeys(), regions: Object.entries(NEON_REGIONS).map(([id, r]) => ({ id, label: r.label })), hostRegions: Object.fromEntries(HOST_IDS.map((h) => [h, hostAdapter(h, "x").regions])), adminEmail: who.email });
}

export async function POST(req: Request) {
  try {
    const who = await deployer();
    if (!who.ok) return who.res;
    const lim = await rateLimit(`export:user:${who.userId}`, LIMITS.exportPerUser);
    if (!lim.ok) return tooManyRequests(lim);
    const body = await readBody(req);
    if (!body) return json({ error: "Invalid request." }, 400);
    const historyId = typeof body.historyId === "string" ? body.historyId : "";
    const row = historyId ? await db.generationHistory.findFirst({ where: { id: historyId, userId: who.userId } }) : null;
    if (!row) return json({ error: "Build not found." }, 404);
    if (row.status !== "DONE") return json({ error: "This build is not finished yet." }, 409);

    const existing = await dbDeployStore.find(who.userId, historyId);
    const hostId = isHostId(body.host) ? body.host : existing && isHostId(existing.provider) ? existing.provider : null;
    if (hostId) return await deployToHost(req, who, row, body, hostId, existing);
    const vAuth = vercelAuthFrom(body, existing?.vercelTeamId);
    if ("error" in vAuth) return json({ error: vAuth.error }, 400);
    const projectName = existing?.projectName ?? (typeof body.projectName === "string" ? body.projectName.trim() : "");
    const nameError = projectNameError(projectName);
    if (nameError) return json({ error: nameError }, 400);
    // the database: one the person already has (any PostgreSQL URL), or a new one on Neon
    const dbPick = databaseFrom(existing ? {} : body, { allowSqlite: false, allowPrivate: false });
    if ("error" in dbPick) return json({ error: dbPick.error }, 400);
    const database = dbPick.database;
    const neonKey = database.mode === "neon" ? neonKeyFrom(body) : null;
    if (!existing && database.mode === "neon" && !neonKey) return json({ error: "Paste your Neon API key (console.neon.tech, Account settings, API keys), or use your own database URL." }, 400);
    const region = isNeonRegion(body.region) ? body.region : DEFAULT_REGION;
    const own = cleanSiteKeys(body.keys);
    if (own.error) return json({ error: own.error }, 400);
    const adminEmail = typeof body.adminEmail === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.adminEmail.trim()) ? body.adminEmail.trim().toLowerCase() : who.email;

    const project = assembleProject({ spec: row.spec, qa: row.qa, flow: row.flow ?? "", frontend: row.frontend, backend: row.backend, database: row.database });
    // with its documents (docs/: SRS, diagrams, test and security reports), like the ZIP and the GitHub push
    const forDb = filesFor(withDocuments(project.files, documentsOfBuild(row)), existing ? engineOf(existing) : dbPick.engine);
    if ("error" in forDb) return json({ error: forDb.error }, 400);
    const origin = publicOrigin(req);
    const result = await startDeploy(
      { userId: who.userId, historyId, files: forDb.files, projectName, region, teamId: vAuth.teamId ?? null, adminEmail, ownKeys: own.keys, database, dbEngine: dbPick.engine },
      {
        store: dbDeployStore,
        vercel: vercelFor(vAuth),
        neon: neonKey ? neonClient(neonKey) : null,
        trialKey: async () => {
          const t = await issueTrialToken(who.userId, "deploy:" + historyId);
          return t ? { url: origin + "/api/gateway/v1", token: t.token } : null;
        },
      }
    );
    await logActivity(who.userId, "DEPLOY", `Deploy ${result.firstDeploy ? "(first)" : "(update)"}: ${result.record.projectName} (${project.files.length} files)`, 0);
    return json({ deployment: publicView(result.record), adminEmail: result.firstDeploy ? adminEmail : null, adminPassword: result.adminPassword, firstDeploy: result.firstDeploy, suggestedName: suggestProjectName(project.appName) });
  } catch (e) {
    return failure(e, "/api/deploy");
  }
}

type Who = { userId: string; email: string };
type Row = NonNullable<Awaited<ReturnType<typeof db.generationHistory.findFirst>>>;

/** Render, Railway, Heroku or DigitalOcean (lib/deploy/host-service.ts). */
async function deployToHost(req: Request, who: Who, row: Row, body: Record<string, unknown>, hostId: (typeof HOST_IDS)[number], existing: Awaited<ReturnType<typeof dbDeployStore.find>>) {
  const hostToken = tokenFrom(body, "hostToken");
  if (!hostToken) return json({ error: "Paste your " + hostId + " token." }, 400);
  const host = hostAdapter(hostId, hostToken);
  const githubToken = tokenFrom(body, "githubToken");
  if (host.needsRepo && !githubToken) return json({ error: "Paste your GitHub token: this host builds the site from a GitHub repository in your account." }, 400);
  const projectName = existing?.projectName ?? (typeof body.projectName === "string" ? body.projectName.trim() : "");
  const nameError = projectNameError(projectName);
  if (nameError) return json({ error: nameError }, 400);
  const region = typeof body.region === "string" && host.regions.some((r) => r.id === body.region) ? body.region : host.regions[0].id;
  const dbPick = databaseFrom(existing ? {} : body, { allowSqlite: false, allowPrivate: false });
  if ("error" in dbPick) return json({ error: dbPick.error }, 400);
  const database = dbPick.database;
  const neonKey = !existing && database.mode === "neon" ? neonKeyFrom(body) : null;
  if (!existing && database.mode === "neon" && !neonKey) return json({ error: "Paste your Neon API key, or use your own database URL." }, 400);
  const own = cleanSiteKeys(body.keys);
  if (own.error) return json({ error: own.error }, 400);
  const adminEmail = typeof body.adminEmail === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.adminEmail.trim()) ? body.adminEmail.trim().toLowerCase() : who.email;
  const project = assembleProject({ spec: row.spec, qa: row.qa, flow: row.flow ?? "", frontend: row.frontend, backend: row.backend, database: row.database });
  const forDb = filesFor(withDocuments(project.files, documentsOfBuild(row)), existing ? engineOf(existing) : dbPick.engine);
  if ("error" in forDb) return json({ error: forDb.error }, 400);
  const origin = publicOrigin(req);
  const r = await startHostDeploy(
    { userId: who.userId, historyId: row.id, files: forDb.files, projectName, region, neonRegion: isNeonRegion(body.neonRegion) ? body.neonRegion : DEFAULT_REGION, adminEmail, ownKeys: own.keys, database, dbEngine: dbPick.engine },
    {
      store: dbDeployStore,
      host,
      neon: neonKey ? neonClient(neonKey) : null,
      github: githubToken ? { token: githubToken, isPrivate: body.repoPrivate !== false } : null,
      trialKey: async () => {
        const t = await issueTrialToken(who.userId, "deploy:" + row.id);
        return t ? { url: origin + "/api/gateway/v1", token: t.token } : null;
      },
    }
  );
  await logActivity(who.userId, "DEPLOY", `Deploy on ${hostId} ${r.firstDeploy ? "(first)" : "(update)"}: ${projectName} (${project.files.length} files)`, 0);
  return json({ deployment: publicView(r.record), adminEmail: r.firstDeploy ? adminEmail : null, adminPassword: r.adminPassword, firstDeploy: r.firstDeploy, repo: r.repo?.url ?? null });
}

/** The database a deployed site uses (kept with the deployment, so a later deploy converts the code the same way). */
function engineOf(rec: { hostData?: Record<string, string> | null }): DbEngine {
  return isDbEngine(rec.hostData?.dbEngine) ? rec.hostData.dbEngine : "postgresql";
}
