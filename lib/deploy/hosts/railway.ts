// Railway (GraphQL Public API, https://docs.railway.com/api, endpoint https://backboard.railway.com/graphql/v2): builds from the
// person's GitHub repository with the project's Dockerfile.
//   me { workspaces }                    the workspace for the new project
//   projectCreate                        the project; its "production" environment
//   serviceCreate (source.repo, variables)   the website, with its settings from the first build on
//   serviceDomainCreate                  its *.up.railway.app address
//   variableCollectionUpsert             settings (a change makes Railway build again)
//   serviceInstanceRedeploy              build and start again
//   deployments(first: 1)                the latest deploy and its status
//   customDomainCreate                   a domain the person owns, with the DNS records Railway asks for
// Railway must be allowed to read the repository (its GitHub app). Usage is billed by Railway to the person's account.
import { callJson, cleanMessage, DeployApiError, type Fetch } from "@/lib/deploy/http";
import type { HostAdapter, HostState } from "@/lib/deploy/hosts/types";
import type { DnsRecord } from "@/lib/deploy/plan";

/* eslint-disable @typescript-eslint/no-explicit-any -- Railway's JSON is read field by field */

const API = "https://backboard.railway.com/graphql/v2";

const STATES: Record<string, HostState> = {
  QUEUED: "QUEUED",
  WAITING: "QUEUED",
  INITIALIZING: "BUILDING",
  BUILDING: "BUILDING",
  DEPLOYING: "BUILDING",
  SUCCESS: "READY",
  SLEEPING: "READY",
  FAILED: "ERROR",
  CRASHED: "ERROR",
  REMOVED: "CANCELED",
  REMOVING: "CANCELED",
  SKIPPED: "CANCELED",
};

export function railwayHost(token: string, fetchFn: Fetch = fetch): HostAdapter {
  const gql = async (query: string, variables: Record<string, unknown> = {}, what = "Railway") => {
    const r = await callJson<any>(fetchFn, API, token, { body: { query, variables }, timeoutMs: 60_000 });
    const err = Array.isArray(r.data?.errors) ? String(r.data.errors[0]?.message ?? "") : "";
    if (r.status === 401 || r.status === 403 || /not authorized|unauthorized|invalid token/i.test(err)) {
      throw new DeployApiError("Railway did not accept this token. Create an account token at railway.com/account/tokens.", 400, "railway");
    }
    if (!r.ok || err) {
      const msg = /repo|github/i.test(err)
        ? "Railway cannot read the GitHub repository. Install Railway's GitHub app for this repository (Railway, Account settings, GitHub), then try again."
        : `${what}: ${cleanMessage(err) || "Railway error " + r.status}`;
      throw new DeployApiError(msg, r.status >= 400 ? r.status : 400, "railway");
    }
    return r.data?.data ?? {};
  };

  return {
    id: "railway",
    needsRepo: true,
    regions: [{ id: "auto", label: "Chosen by Railway (change it later in the service settings)" }],
    guessUrl: () => null, // the address comes from serviceDomainCreate
    async create(s) {
      if (!s.repo) throw new DeployApiError("Railway builds from a GitHub repository, and none was given.", 400, "railway");
      const me = await gql("query { me { workspaces { id } } }", {}, "Could not read the Railway account");
      const workspaceId = me?.me?.workspaces?.[0]?.id;
      const p = await gql(
        "mutation($input: ProjectCreateInput!) { projectCreate(input: $input) { id environments { edges { node { id name } } } } }",
        { input: { name: s.name, ...(typeof workspaceId === "string" ? { workspaceId } : {}) } },
        "Railway could not create the project"
      );
      const projectId = p?.projectCreate?.id;
      const envs: any[] = p?.projectCreate?.environments?.edges ?? [];
      const environmentId = (envs.find((e) => e?.node?.name === "production") ?? envs[0])?.node?.id;
      if (typeof projectId !== "string" || typeof environmentId !== "string") throw new DeployApiError("Railway created no project environment.", 502, "railway");
      const ref = { projectId, data: { environmentId, serviceId: "" } };
      try {
        const svc = await gql(
          "mutation($input: ServiceCreateInput!) { serviceCreate(input: $input) { id } }",
          { input: { projectId, name: "web", branch: s.repo.branch, source: { repo: s.repo.fullName }, variables: Object.fromEntries(s.env.map((v) => [v.key, v.value])) } },
          "Railway could not create the website service"
        );
        const serviceId = svc?.serviceCreate?.id;
        if (typeof serviceId !== "string") throw new DeployApiError("Railway created no service.", 502, "railway");
        ref.data.serviceId = serviceId;
        const dom = await gql("mutation($input: ServiceDomainCreateInput!) { serviceDomainCreate(input: $input) { domain } }", { input: { environmentId, serviceId } }, "Railway could not give the site an address");
        const host = dom?.serviceDomainCreate?.domain;
        return { ref, deploymentId: null, state: "QUEUED", url: typeof host === "string" ? "https://" + host : null };
      } catch (e) {
        await this.remove(ref);
        throw e;
      }
    },
    async setEnv(ref, env) {
      await gql(
        "mutation($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }",
        { input: { projectId: ref.projectId, environmentId: ref.data.environmentId, serviceId: ref.data.serviceId, variables: Object.fromEntries(env.map((v) => [v.key, v.value])) } },
        "Railway could not save the settings"
      );
    },
    async deploy(ref) {
      await gql("mutation($environmentId: String!, $serviceId: String!) { serviceInstanceRedeploy(environmentId: $environmentId, serviceId: $serviceId) }", { environmentId: ref.data.environmentId, serviceId: ref.data.serviceId }, "Railway could not start the deploy");
      return { deploymentId: null, state: "QUEUED", url: null };
    },
    async status(ref) {
      const d = await gql(
        "query($input: DeploymentListInput!) { deployments(first: 1, input: $input) { edges { node { id status staticUrl } } } }",
        { input: { projectId: ref.projectId, environmentId: ref.data.environmentId, serviceId: ref.data.serviceId } },
        "Could not read the Railway deploy"
      );
      const node = d?.deployments?.edges?.[0]?.node;
      const state = node ? (STATES[node.status] ?? "BUILDING") : "QUEUED";
      const url = typeof node?.staticUrl === "string" && node.staticUrl ? "https://" + node.staticUrl.replace(/^https?:\/\//, "") : null;
      return {
        state,
        url,
        log: state === "ERROR" ? ["The build or the start failed. Open the deployment on Railway for the build and deploy logs."] : [],
        dashboardUrl: `https://railway.com/project/${encodeURIComponent(ref.projectId)}`,
      };
    },
    async addDomain(ref, domain) {
      const r = await gql(
        "mutation($input: CustomDomainCreateInput!) { customDomainCreate(input: $input) { id status { dnsRecords { hostlabel requiredValue recordType } } } }",
        { input: { domain, projectId: ref.projectId, environmentId: ref.data.environmentId, serviceId: ref.data.serviceId } },
        `Railway could not add ${domain}`
      );
      const records: DnsRecord[] = (r?.customDomainCreate?.status?.dnsRecords ?? [])
        .filter((x: any) => typeof x?.requiredValue === "string")
        .map((x: any) => ({ type: /TXT/i.test(String(x.recordType)) ? "TXT" : /A$/i.test(String(x.recordType)) && !/CNAME/i.test(String(x.recordType)) ? "A" : "CNAME", name: String(x.hostlabel || "@"), value: x.requiredValue, why: "Railway asks for this record" }));
      return { name: domain, verified: false, configured: false, records };
    },
    async remove(ref) {
      try {
        await gql("mutation($id: String!) { projectDelete(id: $id) }", { id: ref.projectId });
        return true;
      } catch {
        return false;
      }
    },
  };
}
