import { logActivity } from "@/lib/activity";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { checkDomain, connectDomain, publicView } from "@/lib/deploy/service";
import { dbDeployStore } from "@/lib/deploy/store-db";
import { deployer, failure, json, readBody, tokenFrom, vercelAuthFrom, vercelFor } from "@/lib/deploy/route-helpers";
import { hostAdapter, isHostId } from "@/lib/deploy/hosts";
import { checkHostDomain, connectHostDomain } from "@/lib/deploy/host-service";

// Connects a domain the person already owns to their deployed site and tells them the DNS records to add; "check" looks again
// after they changed their DNS. Nothing is bought here.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const who = await deployer();
    if (!who.ok) return who.res;
    const lim = await rateLimit(`export:user:${who.userId}`, LIMITS.exportPerUser);
    if (!lim.ok) return tooManyRequests(lim);
    const body = await readBody(req);
    const id = typeof body?.id === "string" ? body.id : "";
    const rec = id ? await dbDeployStore.get(who.userId, id) : null;
    if (!body || !rec) return json({ error: "Deployment not found." }, 404);
    if (isHostId(rec.provider)) {
      const token = tokenFrom(body, "hostToken");
      if (!token) return json({ error: "Paste your " + rec.provider + " token." }, 400);
      const hdeps = { store: dbDeployStore, host: hostAdapter(rec.provider, token) };
      const r = body.action === "check" ? await checkHostDomain(who.userId, id, body.domain, hdeps) : await connectHostDomain(who.userId, id, body.domain, hdeps);
      if (body.action !== "check") await logActivity(who.userId, "DEPLOY_DOMAIN", `Domain connected: ${r.domain.name} -> ${rec.projectName} (${rec.provider})`, 0);
      return json({ deployment: publicView(r.record), domain: r.domain });
    }
    const vAuth = vercelAuthFrom(body, rec.vercelTeamId);
    if ("error" in vAuth) return json({ error: vAuth.error }, 400);
    const deps = { store: dbDeployStore, vercel: vercelFor(vAuth) };
    const r = body.action === "check" ? await checkDomain(who.userId, id, body.domain, deps) : await connectDomain(who.userId, id, body.domain, deps);
    if (body.action !== "check") await logActivity(who.userId, "DEPLOY_DOMAIN", `Domain connected: ${r.domain.name} -> ${rec.projectName}`, 0);
    return json({ deployment: publicView(r.record), domain: r.domain });
  } catch (e) {
    return failure(e, "/api/deploy/domain");
  }
}
