import "server-only";
// The deploy records in the studio's database (model SiteDeployment). Only ids, addresses and states: no tokens, no secrets.
import { db } from "@/lib/db";
import type { DeployRecord, DeployStore, DomainState } from "@/lib/deploy/service";
import type { Health } from "@/lib/deploy/plan";

type Row = Awaited<ReturnType<typeof db.siteDeployment.findFirst>>;

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

function toRecord(r: NonNullable<Row>): DeployRecord {
  return {
    id: r.id,
    userId: r.userId,
    historyId: r.historyId,
    projectName: r.projectName,
    provider: r.provider,
    vercelProjectId: r.vercelProjectId,
    hostData: parse<Record<string, string> | null>(r.hostData, null),
    vercelTeamId: r.vercelTeamId,
    neonProjectId: r.neonProjectId,
    region: r.region,
    deploymentId: r.deploymentId,
    url: r.url,
    status: r.status,
    health: parse<Health | null>(r.health, null),
    domains: parse<DomainState[]>(r.domains, []),
    error: r.error,
    updatedAt: r.updatedAt,
  };
}

export const dbDeployStore: DeployStore = {
  async find(userId, historyId) {
    const r = await db.siteDeployment.findUnique({ where: { userId_historyId: { userId, historyId } } });
    return r ? toRecord(r) : null;
  },
  async get(userId, id) {
    const r = await db.siteDeployment.findFirst({ where: { id, userId } });
    return r ? toRecord(r) : null;
  },
  async save(rec) {
    const data = {
      projectName: rec.projectName,
      provider: rec.provider ?? "vercel",
      vercelProjectId: rec.vercelProjectId,
      hostData: rec.hostData ? JSON.stringify(rec.hostData) : null,
      vercelTeamId: rec.vercelTeamId,
      neonProjectId: rec.neonProjectId,
      region: rec.region,
      deploymentId: rec.deploymentId,
      url: rec.url,
      status: rec.status,
      health: rec.health ? JSON.stringify(rec.health) : null,
      domains: JSON.stringify(rec.domains ?? []),
      error: rec.error ? rec.error.slice(0, 2000) : null,
    };
    const r = await db.siteDeployment.upsert({
      where: { userId_historyId: { userId: rec.userId, historyId: rec.historyId } },
      create: { userId: rec.userId, historyId: rec.historyId, ...data },
      update: data,
    });
    return toRecord(r);
  },
};
