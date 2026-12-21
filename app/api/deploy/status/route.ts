import { checkDeploy, publicView } from "@/lib/deploy/service";
import { dbDeployStore } from "@/lib/deploy/store-db";
import { deployer, failure, json, readBody, tokenFrom, vercelAuthFrom, vercelFor } from "@/lib/deploy/route-helpers";
import { hostAdapter, isHostId } from "@/lib/deploy/hosts";
import { checkHostDeploy } from "@/lib/deploy/host-service";

// Where a deploy is (building, live, failed with the end of its build log) and, once live, the health check of the site.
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
    if (isHostId(rec.provider)) {
      const token = tokenFrom(body, "hostToken");
      if (!token) return json({ error: "Paste your " + rec.provider + " token." }, 400);
      const r = await checkHostDeploy(who.userId, id, { store: dbDeployStore, host: hostAdapter(rec.provider, token) });
      return json({ deployment: publicView(r.record), state: r.state, buildLog: r.buildLog, rebuilding: r.rebuilding, inspectorUrl: r.dashboardUrl });
    }
    const vAuth = vercelAuthFrom(body, rec.vercelTeamId);
    if ("error" in vAuth) return json({ error: vAuth.error }, 400);
    const r = await checkDeploy(who.userId, id, { store: dbDeployStore, vercel: vercelFor(vAuth) });
    return json({ deployment: publicView(r.record), state: r.deployment.state, buildLog: r.buildLog, rebuilding: r.rebuilding, inspectorUrl: r.deployment.inspectorUrl });
  } catch (e) {
    return failure(e, "/api/deploy/status");
  }
}
