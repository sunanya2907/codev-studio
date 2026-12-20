import { logActivity } from "@/lib/activity";
import { checkDomain, connectDomain, publicView } from "@/lib/deploy/service";
import { dbDeployStore } from "@/lib/deploy/store-db";
import { deployer, failure, json, readBody, vercelAuthFrom, vercelFor } from "@/lib/deploy/route-helpers";

// Connects a domain the person already owns to their deployed site and tells them the DNS records to add; "check" looks again
// after they changed their DNS. Nothing is bought here.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const who = await deployer();
    if (!who.ok) return who.res;
    const body = await readBody(req);
    const id = typeof body?.id === "string" ? body.id : "";
    const rec = id ? await dbDeployStore.get(who.userId, id) : null;
    if (!body || !rec) return json({ error: "Deployment not found." }, 404);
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
