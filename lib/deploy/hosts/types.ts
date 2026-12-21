// One interface for every host Build_Core deploys to with one click (besides Vercel, which has its own flow in lib/deploy/service.ts).
// Each host gets the person's token for one request at a time; what is stored is only HostRef (ids and the address).
import type { GenFile } from "@/lib/files";
import type { PushedRepo } from "@/lib/deploy/github";
import type { DnsRecord } from "@/lib/deploy/plan";

export type HostId = "render" | "railway" | "heroku" | "digitalocean";
export type HostState = "QUEUED" | "BUILDING" | "READY" | "ERROR" | "CANCELED";
export type EnvVar = { key: string; value: string };

/** What a host needs to find the site again: its main id, other ids it needs, and the repository it builds from. */
export type HostRef = { projectId: string; data: Record<string, string> };

export type HostStart = { name: string; region: string; env: EnvVar[]; files: GenFile[]; repo: PushedRepo | null };
export type HostDeployment = { deploymentId: string | null; state: HostState; url: string | null };
export type HostStatus = { state: HostState; url: string | null; log: string[]; dashboardUrl: string | null };
export type HostDomain = { name: string; verified: boolean; configured: boolean; records: DnsRecord[] };

export type HostAdapter = {
  id: HostId;
  /** builds from a GitHub repository (the project is pushed there first) */
  needsRepo: boolean;
  regions: { id: string; label: string }[];
  /** the address a site of this name will most likely get (used for NEXT_PUBLIC_APP_URL before the host says) */
  guessUrl(name: string): string | null;
  /** builtWithUrl: the address the host put into NEXT_PUBLIC_APP_URL itself (Heroku knows it before building) */
  create(s: HostStart): Promise<{ ref: HostRef; builtWithUrl?: string | null } & HostDeployment>;
  setEnv(ref: HostRef, env: EnvVar[]): Promise<void>;
  /** builds and starts the current code again (files: for hosts that take an upload instead of a repository) */
  deploy(ref: HostRef, files: GenFile[]): Promise<HostDeployment>;
  status(ref: HostRef, deploymentId: string | null): Promise<HostStatus>;
  addDomain(ref: HostRef, domain: string): Promise<HostDomain>;
  /** best effort, never throws: removes what create() made when the deploy could not start */
  remove(ref: HostRef): Promise<boolean>;
};
