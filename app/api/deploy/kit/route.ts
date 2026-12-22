import { db } from "@/lib/db";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { logActivity } from "@/lib/activity";
import { issueTrialToken, publicOrigin } from "@/lib/gateway";
import { hostById } from "@/lib/deploy/catalog";
import { buildKit, cleanSiteUrl } from "@/lib/deploy/kit";
import { DEFAULT_REGION, isNeonRegion, neonClient } from "@/lib/deploy/neon";
import { cleanSiteKeys, suggestProjectName } from "@/lib/deploy/plan";
import { appNameFromSpec } from "@/lib/project";
import { databaseFrom, deployer, failure, json, neonKeyFrom, readBody } from "@/lib/deploy/route-helpers";
import { convertProject, ENGINE_INFO } from "@/lib/db-engines";
import { assembleProject } from "@/lib/project";

// The deploy kit for a guided host (Netlify, Render, Railway, Heroku, a VPS, a Node.js panel ...): the settings block and the
// steps, made for this person and this build. Shown once, never stored. With "neon", a database is created in their account.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const who = await deployer();
    if (!who.ok) return who.res;
    const lim = await rateLimit(`export:user:${who.userId}`, LIMITS.exportPerUser);
    if (!lim.ok) return tooManyRequests(lim);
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
    let engine: import("@/lib/db-engines").DbEngine = "postgresql";
    if (choice?.mode === "url") {
      const picked = databaseFrom(body, { allowSqlite: sameServer, allowPrivate: sameServer });
      if ("error" in picked) return json({ error: picked.error }, 400);
      databaseUrl = (picked.database as { url: string }).url;
      engine = picked.engine;
    } else if (choice?.mode === "neon") {
      const key = neonKeyFrom(body);
      if (!key) return json({ error: "Paste your Neon API key (console.neon.tech, Account settings, API keys)." }, 400);
      const region = isNeonRegion(body.region) ? body.region : DEFAULT_REGION;
      databaseUrl = (await neonClient(key).createDatabase(suggestProjectName(appNameFromSpec(row.spec)), region)).databaseUrl;
    } else if (!(choice?.mode === "bundled" && host.id === "vps")) {
      return json({ error: "Choose the database." }, 400);
    }

    const t = await issueTrialToken(who.userId, `deploy:${host.id}:${historyId}`);
    // another database: what the conversion changes, and anything it cannot convert
    let conversion: { engine: string; name: string; changed: string[]; problems: string[] } | null = null;
    if (engine !== "postgresql") {
      const full = await db.generationHistory.findFirst({ where: { id: historyId, userId: who.userId } });
      const c = convertProject(assembleProject({ spec: full!.spec, qa: full!.qa, flow: full!.flow ?? "", frontend: full!.frontend, backend: full!.backend, database: full!.database }).files, engine);
      if (c.problems.length) return json({ error: `This site cannot run on ${ENGINE_INFO[engine].name} as it is: ${c.problems.join(" ")}` }, 400);
      conversion = { engine, name: ENGINE_INFO[engine].name, changed: c.changed, problems: c.problems };
    }
    const kit = buildKit({ host, databaseUrl, adminEmail, siteUrl: cleanSiteUrl(body.siteUrl), gateway: t ? { url: publicOrigin(req) + "/api/gateway/v1", token: t.token } : null, own: own.keys });
    await logActivity(who.userId, "DEPLOY", `Deploy kit: ${host.name}${choice?.mode === "neon" ? " + new Neon database" : ""}`, 0);
    return json({ kit: conversion ? { ...kit, conversion, notes: [`Use "Download ZIP" or "Push to GitHub" from this window: they give the version converted for ${conversion.name}.`, ...kit.notes] } : kit });
  } catch (e) {
    return failure(e, "/api/deploy/kit");
  }
}
