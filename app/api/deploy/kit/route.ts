import { db } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { issueTrialToken, publicOrigin } from "@/lib/gateway";
import { checkPostgresUrl, hostById } from "@/lib/deploy/catalog";
import { buildKit, cleanSiteUrl } from "@/lib/deploy/kit";
import { DEFAULT_REGION, isNeonRegion, neonClient } from "@/lib/deploy/neon";
import { cleanSiteKeys, suggestProjectName } from "@/lib/deploy/plan";
import { appNameFromSpec } from "@/lib/project";
import { deployer, failure, json, neonKeyFrom, readBody } from "@/lib/deploy/route-helpers";

// The deploy kit for a guided host (Netlify, Render, Railway, Heroku, a VPS, a Node.js panel ...): the settings block and the
// steps, made for this person and this build. Shown once, never stored. With "neon", a database is created in their account.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const who = await deployer();
    if (!who.ok) return who.res;
    const body = await readBody(req);
    if (!body) return json({ error: "Invalid request." }, 400);
    const historyId = typeof body.historyId === "string" ? body.historyId : "";
    const row = historyId ? await db.generationHistory.findFirst({ where: { id: historyId, userId: who.userId }, select: { id: true, status: true, spec: true } }) : null;
    if (!row) return json({ error: "Build not found." }, 404);
    if (row.status !== "DONE") return json({ error: "This build is not finished yet." }, 409);
    const host = hostById(body.host);
    if (!host || host.group === "unsupported") return json({ error: host?.reason ?? "Choose a host." }, 400);
    const own = cleanSiteKeys(body.keys);
    if (own.error) return json({ error: own.error }, 400);
    const adminEmail = typeof body.adminEmail === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.adminEmail.trim()) ? body.adminEmail.trim().toLowerCase() : who.email;
    const sameServer = host.id === "vps" || host.id === "node-panel"; // the database may live on the same machine

    const choice = body.database as { mode?: unknown; url?: unknown } | undefined;
    let databaseUrl: string | null = null;
    if (choice?.mode === "url") {
      const checked = checkPostgresUrl(choice.url, { allowPrivate: sameServer });
      if ("error" in checked) return json({ error: checked.error }, 400);
      databaseUrl = checked.url;
    } else if (choice?.mode === "neon") {
      const key = neonKeyFrom(body);
      if (!key) return json({ error: "Paste your Neon API key (console.neon.tech, Account settings, API keys)." }, 400);
      const region = isNeonRegion(body.region) ? body.region : DEFAULT_REGION;
      databaseUrl = (await neonClient(key).createDatabase(suggestProjectName(appNameFromSpec(row.spec)), region)).databaseUrl;
    } else if (!(choice?.mode === "bundled" && host.id === "vps")) {
      return json({ error: "Choose the database." }, 400);
    }

    const t = await issueTrialToken(who.userId, `deploy:${host.id}:${historyId}`);
    const kit = buildKit({ host, databaseUrl, adminEmail, siteUrl: cleanSiteUrl(body.siteUrl), gateway: t ? { url: publicOrigin(req) + "/api/gateway/v1", token: t.token } : null, own: own.keys });
    await logActivity(who.userId, "DEPLOY", `Deploy kit: ${host.name}${choice?.mode === "neon" ? " + new Neon database" : ""}`, 0);
    return json({ kit });
  } catch (e) {
    return failure(e, "/api/deploy/kit");
  }
}
