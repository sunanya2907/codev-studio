import { checkDeploy, publicView } from "@/lib/deploy/service";
import { dbDeployStore } from "@/lib/deploy/store-db";
import { deployer, failure, json, readBody, vercelAuthFrom, vercelFor } from "@/lib/deploy/route-helpers";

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
    const vAuth = vercelAuthFrom(body, rec.vercelTeamId);
    if ("error" in vAuth) return json({ error: vAuth.error }, 400);
    const r = await checkDeploy(who.userId, id, { store: dbDeployStore, vercel: vercelFor(vAuth) });
    return json({ deployment: publicView(r.record), state: r.deployment.state, buildLog: r.buildLog, rebuilding: r.rebuilding, inspectorUrl: r.deployment.inspectorUrl });
  } catch (e) {
    return failure(e, "/api/deploy/status");
  }
}
