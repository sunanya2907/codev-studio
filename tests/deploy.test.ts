// One-click deploy (lib/deploy): the Vercel and Neon clients, the deploy steps, the health check and custom domains, all against
// fakes of Vercel's and Neon's APIs and of the live site. No real account, no network.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { neonClient, withSsl } from "@/lib/deploy/neon";
import { vercelClient } from "@/lib/deploy/vercel";
import { cleanMessage } from "@/lib/deploy/http";
import {
  cleanDomain,
  cleanSiteKeys,
  deployFiles,
  dnsRecords,
  firstDeployEnv,
  healthCheck,
  isApex,
  optionalSiteKeys,
  productionUrl,
  projectNameError,
  safeSiteUrl,
  suggestProjectName,
} from "@/lib/deploy/plan";
import { checkDeploy, checkDomain, connectDomain, publicView, startDeploy, type DeployRecord, type DeployStore } from "@/lib/deploy/service";
import { assembleProject } from "@/lib/project";
import { FAKE } from "./fixtures/fake-secrets";

// ---------------------------------------------------------------------------------------------------- fake services
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies of the fakes
type Call = { method: string; url: URL; headers: Record<string, string>; body: any };
type Reply = { status?: number; json?: unknown; text?: string };

const VERCEL_TOKEN = "vrc_" + "a".repeat(24);
const NEON_KEY = "napi_" + "b".repeat(24);
const DB_URL = "postgresql://owner:" + "p".repeat(12) + "@ep-cool-1.ap-southeast-1.aws.neon.tech/neondb";

function fakeNet(route: (c: Call) => Reply | undefined) {
  const calls: Call[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    let body: unknown = init?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        /* text */
      }
    } else if (body instanceof Uint8Array) body = Buffer.from(body).toString("utf8");
    const c: Call = { method: init?.method ?? "GET", url, headers, body };
    calls.push(c);
    const r = route(c) ?? { status: 404, json: { error: { message: "not found" } } };
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

/** Vercel + Neon behaving like the real APIs for one project. */
function services(opts: { nameTaken?: boolean; deployFails?: boolean; neonNeedsOrg?: boolean; neonFails?: boolean; alias?: string; state?: string } = {}) {
  let state = opts.state ?? "BUILDING";
  const env = new Map<string, string>();
  const uploaded = new Map<string, string>();
  const domains = new Map<string, { verified: boolean }>();
  const net = fakeNet((c) => {
    const p = c.url.pathname;
    if (c.url.hostname === "api.vercel.com") {
      if (p === "/v11/projects" && c.method === "POST") return opts.nameTaken ? { status: 409, json: { error: { code: "conflict", message: "Project already exists" } } } : { json: { id: "prj_1", name: c.body.name } };
      if (p === "/v9/projects/prj_1" && c.method === "GET") return { json: { id: "prj_1", name: "corner-shop" } };
      if (p === "/v9/projects/prj_1" && c.method === "DELETE") return { status: 204, text: "" };
      if (p === "/v10/projects/prj_1/env") {
        for (const v of c.body) env.set(v.key, v.value);
        return { json: { created: c.body, failed: [] } };
      }
      if (p === "/v2/files") {
        uploaded.set(c.headers["x-vercel-digest"], c.body);
        return { json: {} };
      }
      if (p === "/v13/deployments" && c.method === "POST") {
        if (opts.deployFails) return { status: 400, json: { error: { code: "bad_request", message: "Invalid files" } } };
        return { json: { id: c.body.deploymentId ? "dpl_2" : "dpl_1", readyState: "QUEUED", url: "corner-shop-abc123.vercel.app" } };
      }
      if (p.startsWith("/v13/deployments/")) return { json: { id: p.split("/").pop(), readyState: state, url: "corner-shop-abc123.vercel.app", alias: state === "READY" ? [opts.alias ?? "corner-shop.vercel.app", "corner-shop-git-main-me.vercel.app"] : [], errorMessage: state === "ERROR" ? "Command \"npm run vercel-build\" exited with 1" : null, inspectorUrl: "https://vercel.com/me/corner-shop/dpl" } };
      if (p.startsWith("/v3/deployments/")) return { json: [{ type: "stdout", text: "Installing..." }, { type: "stderr", text: "Type error: x is not a number" }] };
      if (p === "/v10/projects/prj_1/domains") {
        domains.set(c.body.name, { verified: true });
        return { json: { name: c.body.name, verified: true } };
      }
      const dm = /^\/v9\/projects\/prj_1\/domains\/([^/]+)(\/verify)?$/.exec(p);
      if (dm) return { json: { name: dm[1], verified: domains.get(dm[1])?.verified ?? false, verification: [] } };
      const cm = /^\/v6\/domains\/([^/]+)\/config$/.exec(p);
      if (cm) return { json: { misconfigured: true, recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }], recommendedCNAME: [{ rank: 1, value: "cname.vercel-dns.com." }] } };
    }
    if (c.url.hostname === "console.neon.tech") {
      if (p === "/api/v2/projects" && c.method === "POST") {
        if (opts.neonFails) return { status: 422, json: { message: "projects limit exceeded" } };
        if (opts.neonNeedsOrg && !c.body.project.org_id) return { status: 400, json: { message: "org_id is required for personal API keys" } };
        return { status: 201, json: { project: { id: "proj-neon-1" }, connection_uris: [{ connection_uri: DB_URL }] } };
      }
      if (p === "/api/v2/users/me/organizations") return { json: { organizations: [{ id: "org-1" }] } };
      if (p === "/api/v2/projects/proj-neon-1" && c.method === "DELETE") return { json: {} };
    }
    // the live site
    if (c.url.hostname.endsWith(".vercel.app") || c.url.hostname === "corner.in") {
      if (p === "/") return { text: "<!doctype html><html><body>Shop</body></html>" };
      if (p === "/robots.txt") return { text: "User-Agent: *\nAllow: /" };
      if (p === "/api/settings") return { json: { settings: {} } };
    }
    return undefined;
  });
  return { ...net, env, uploaded, domains, setState: (s: string) => (state = s) };
}

function memoryStore(): DeployStore & { rows: DeployRecord[] } {
  const rows: DeployRecord[] = [];
  return {
    rows,
    async find(u, h) {
      return rows.find((r) => r.userId === u && r.historyId === h) ?? null;
    },
    async get(u, id) {
      return rows.find((r) => r.userId === u && r.id === id) ?? null;
    },
    async save(rec) {
      const i = rows.findIndex((r) => r.userId === rec.userId && r.historyId === rec.historyId);
      const full = { ...rec, id: i >= 0 ? rows[i].id : "dep_" + (rows.length + 1) } as DeployRecord;
      if (i >= 0) rows[i] = full;
      else rows.push(full);
      return full;
    },
  };
}

const project = () =>
  assembleProject({
    spec: "# Corner Shop\n\nCorner Shop sells fresh vegetables from local farms with same-day delivery in the city.\n",
    qa: "qa",
    frontend: '=== FILE: app/page.tsx ===\nexport default function H() { return <main><h1>Shop</h1></main>; }\n\n=== FILE: .env ===\nDATABASE_URL="x"\n',
    backend: "",
    database: 'datasource db { provider = "postgresql" url = env("DATABASE_URL") }',
  }).files;

const input = (over: Partial<Parameters<typeof startDeploy>[0]> = {}) => ({ userId: "u1", historyId: "h1", files: project(), projectName: "corner-shop", adminEmail: "owner@example.com", ownKeys: [], ...over });
const deps = (s: ReturnType<typeof services>, store = memoryStore()) => ({
  store,
  vercel: vercelClient({ token: VERCEL_TOKEN }, s.fetchFn),
  neon: neonClient(NEON_KEY, s.fetchFn),
  trialKey: async () => ({ url: "https://build-core.example/api/gateway/v1", token: "bcg_" + "c".repeat(64) }),
  fetchFn: s.fetchFn,
});

// ---------------------------------------------------------------------------------------------------------- tests
describe("deploy plan (pure)", () => {
  it("project names follow Vercel's rules; a name is suggested from the app name", () => {
    expect(projectNameError("corner-shop")).toBeNull();
    for (const bad of ["Corner", "-shop", "shop-", "a---b", "my shop", ""]) expect(projectNameError(bad), bad).not.toBeNull();
    expect(suggestProjectName("Sunrise Clinic & Labs!")).toBe("sunrise-clinic-labs");
    expect(suggestProjectName("!!!")).toBe("my-site");
  });

  it("deploys the Export ZIP files, never a secrets file or build output; refuses oversized projects", () => {
    const files = [...project(), { path: ".next/x.js", content: "x" }, { path: "node_modules/a/b.js", content: "x" }, { path: "app/.env.local", content: "S=1" }];
    const out = deployFiles(files).map((f) => f.path);
    expect(out).toContain("app/page.tsx");
    expect(out).toContain("package.json");
    expect(out).toContain(".env.example");
    expect(out.some((p) => /(^|\/)\.env($|\.local)|\.next|node_modules/.test(p))).toBe(false);
    expect(() => deployFiles([{ path: "big.txt", content: "x".repeat(8_000_001) }])).toThrow(/too large/);
  });

  it("only the optional provider keys of the generated .env.example can be set, as single-line values", () => {
    const keys = optionalSiteKeys();
    for (const k of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "STRIPE_SECRET_KEY", "RESEND_API_KEY", "GOOGLE_CLIENT_ID"]) expect(keys).toContain(k);
    for (const k of ["DATABASE_URL", "SESSION_SECRET", "ADMIN_PASSWORD", "BUILD_CORE_GATEWAY_TOKEN", "NEXT_PUBLIC_APP_URL"]) expect(keys).not.toContain(k);
    expect(cleanSiteKeys({ RAZORPAY_KEY_ID: " rzp_test_1 ", RESEND_API_KEY: "" })).toEqual({ keys: [{ key: "RAZORPAY_KEY_ID", value: "rzp_test_1" }], error: null });
    expect(cleanSiteKeys({ DATABASE_URL: "postgres://x" }).error).toMatch(/cannot be set/);
    expect(cleanSiteKeys({ RESEND_API_KEY: "a\nNEXT=1" }).error).toMatch(/does not look right/);
  });

  it("first-deploy settings: database, a random session secret and admin password, the address, the trial key, own keys", () => {
    const a = firstDeployEnv({ databaseUrl: DB_URL, adminEmail: "o@x.in", siteUrl: "https://s.vercel.app", gateway: { url: "https://g/api/gateway/v1", token: "bcg_t" }, own: [{ key: "RAZORPAY_KEY_ID", value: "rzp" }] });
    const b = firstDeployEnv({ databaseUrl: DB_URL, adminEmail: "o@x.in", siteUrl: "https://s.vercel.app", own: [] });
    const get = (e: typeof a.env, k: string) => e.find((v) => v.key === k)?.value;
    expect(a.env.map((v) => v.key)).toEqual(["DATABASE_URL", "SESSION_SECRET", "ADMIN_EMAIL", "ADMIN_PASSWORD", "NEXT_PUBLIC_APP_URL", "BUILD_CORE_GATEWAY_URL", "BUILD_CORE_GATEWAY_TOKEN", "RAZORPAY_KEY_ID"]);
    expect(get(a.env, "SESSION_SECRET")!.length).toBeGreaterThanOrEqual(40);
    expect(get(a.env, "SESSION_SECRET")).not.toBe(get(b.env, "SESSION_SECRET"));
    expect(a.adminPassword).toBe(get(a.env, "ADMIN_PASSWORD"));
    expect(a.adminPassword.length).toBeGreaterThanOrEqual(16);
    expect(b.env.some((v) => v.key.startsWith("BUILD_CORE_"))).toBe(false);
  });

  it("the live address is the shortest *.vercel.app alias; only Vercel or connected addresses are ever fetched", () => {
    expect(productionUrl(["corner-shop-git-main-me.vercel.app", "corner-shop.vercel.app", "corner.in"], "x-abc.vercel.app")).toBe("https://corner-shop.vercel.app");
    expect(productionUrl([], "corner-shop-abc.vercel.app")).toBe("https://corner-shop-abc.vercel.app");
    expect(productionUrl([], "evil.example.com")).toBeNull();
    expect(safeSiteUrl("https://a.vercel.app")).not.toBeNull();
    for (const bad of ["http://a.vercel.app", "https://u:p@a.vercel.app", "https://a.vercel.app:8443", "https://169.254.169.254", "https://example.com", "file:///etc/passwd"]) expect(safeSiteUrl(bad), bad).toBeNull();
    expect(safeSiteUrl("https://corner.in", ["corner.in"])).not.toBeNull();
  });

  it("domains: cleaned, Vercel addresses refused; apex gets an A record, a subdomain a CNAME, a taken one a TXT proof", () => {
    expect(cleanDomain(" HTTPS://Shop.Corner.IN/path ")).toBe("shop.corner.in");
    for (const bad of ["x.vercel.app", "localhost", "no_underscore.com", "a", "-a.com", 42]) expect(cleanDomain(bad), String(bad)).toBeNull();
    expect(isApex("corner.in")).toBe(true);
    expect(isApex("corner.co.in")).toBe(true);
    expect(isApex("shop.corner.in")).toBe(false);
    const base = { verified: true, misconfigured: true, verification: [], recommendedIPv4: "76.76.21.21", recommendedCNAME: "cname.vercel-dns.com." };
    expect(dnsRecords({ ...base, name: "corner.co.in" })).toEqual([{ type: "A", name: "@", value: "76.76.21.21", why: expect.any(String) }]);
    expect(dnsRecords({ ...base, name: "shop.corner.in" })).toEqual([{ type: "CNAME", name: "shop", value: "cname.vercel-dns.com.", why: expect.any(String) }]);
    expect(dnsRecords({ ...base, name: "corner.in", misconfigured: false, verified: false, verification: [{ type: "TXT", domain: "_vercel.corner.in", value: "vc-domain-verify=corner.in,abc" }] })).toEqual([
      { type: "TXT", name: "_vercel.corner.in", value: "vc-domain-verify=corner.in,abc", why: expect.any(String) },
    ]);
  });

  it("provider messages never carry a token or a connection string", () => {
    expect(cleanMessage(`bad ${DB_URL} and ${VERCEL_TOKEN}${"z".repeat(20)}`)).toBe("bad [connection string] and [hidden]");
    expect(withSsl(DB_URL)).toBe(DB_URL + "?sslmode=require");
    expect(withSsl(DB_URL + "?sslmode=verify-full")).toBe(DB_URL + "?sslmode=verify-full");
  });
});

describe("Vercel and Neon clients", () => {
  it("Vercel: token only in the Authorization header, team id in the query, the project created for Next.js in the chosen region", async () => {
    const s = services();
    const v = vercelClient({ token: VERCEL_TOKEN, teamId: "team_abc123" }, s.fetchFn);
    await v.createProject("corner-shop", "sin1");
    const c = s.calls[0];
    expect(c.headers.authorization).toBe("Bearer " + VERCEL_TOKEN);
    expect(c.url.searchParams.get("teamId")).toBe("team_abc123");
    expect(c.url.toString()).not.toContain(VERCEL_TOKEN);
    expect(c.body).toEqual({ name: "corner-shop", framework: "nextjs", buildCommand: "npm run vercel-build", installCommand: "npm install", serverlessFunctionRegion: "sin1" });
  });

  it("Vercel: a taken name, a bad token and a failed setting are clear errors without the token", async () => {
    await expect(vercelClient({ token: VERCEL_TOKEN }, services({ nameTaken: true }).fetchFn).createProject("corner-shop", "sin1")).rejects.toThrow(/already exists.*Pick another name/);
    const bad = fakeNet(() => ({ status: 403, json: { error: { message: "Not authorized " + VERCEL_TOKEN } } }));
    const e = await vercelClient({ token: VERCEL_TOKEN }, bad.fetchFn).whoAmI().catch((x: Error) => x);
    expect((e as Error).message).toMatch(/did not accept this token/);
    expect((e as Error).message).not.toContain(VERCEL_TOKEN);
    const half = fakeNet(() => ({ json: { failed: [{ error: { message: "value too long" } }] } }));
    await expect(vercelClient({ token: VERCEL_TOKEN }, half.fetchFn).setEnv("prj_1", [{ key: "A", value: "b" }])).rejects.toThrow(/could not save 1 setting/);
  });

  it("Vercel: settings are encrypted, for production and preview, upserted", async () => {
    const s = services();
    await vercelClient({ token: VERCEL_TOKEN }, s.fetchFn).setEnv("prj_1", [{ key: "DATABASE_URL", value: DB_URL }]);
    const c = s.calls[0];
    expect(c.url.searchParams.get("upsert")).toBe("true");
    expect(c.body).toEqual([{ key: "DATABASE_URL", value: DB_URL, type: "encrypted", target: ["production", "preview"] }]);
  });

  it("Vercel: every file is uploaded by its SHA1 and the production deployment references them", async () => {
    const s = services();
    const v = vercelClient({ token: VERCEL_TOKEN }, s.fetchFn);
    const refs = await v.uploadFiles([{ path: "app/page.tsx", content: "export default 1;\n" }, { path: "README.md", content: "# x" }]);
    const sha = createHash("sha1").update("export default 1;\n").digest("hex");
    expect(refs[0]).toEqual({ file: "app/page.tsx", sha, size: 18 });
    expect(s.uploaded.get(sha)).toBe("export default 1;\n");
    const d = await v.deploy("corner-shop", "prj_1", refs);
    const call = s.calls.find((c) => c.url.pathname === "/v13/deployments")!;
    expect(call.body).toMatchObject({ name: "corner-shop", project: "prj_1", target: "production", files: refs, projectSettings: { framework: "nextjs", buildCommand: "npm run vercel-build", nodeVersion: "22.x" } });
    expect(call.url.searchParams.get("skipAutoDetectionConfirmation")).toBe("1");
    expect(d).toMatchObject({ id: "dpl_1", state: "QUEUED" });
  });

  it("Neon: a database in the chosen region with sslmode=require; a personal key gets its organization; limits are explained", async () => {
    const s = services({ neonNeedsOrg: true });
    const r = await neonClient(NEON_KEY, s.fetchFn).createDatabase("corner-shop", "aws-ap-southeast-1");
    expect(r).toEqual({ projectId: "proj-neon-1", databaseUrl: DB_URL + "?sslmode=require" });
    const creates = s.calls.filter((c) => c.url.pathname === "/api/v2/projects");
    expect(creates.map((c) => c.body.project)).toEqual([
      { name: "corner-shop", region_id: "aws-ap-southeast-1", pg_version: 17 },
      { name: "corner-shop", region_id: "aws-ap-southeast-1", pg_version: 17, org_id: "org-1" },
    ]);
    await expect(neonClient(NEON_KEY, services({ neonFails: true }).fetchFn).createDatabase("x", "aws-us-east-1")).rejects.toThrow(/no room for another project/);
  });
});

describe("deploying a site", () => {
  it("first deploy: database, project, settings, files, production deployment; the record keeps no secret", async () => {
    const s = services();
    const d = deps(s);
    const r = await startDeploy(input({ ownKeys: [{ key: "RAZORPAY_KEY_ID", value: "rzp_test_1" }] }), d);
    expect(r.firstDeploy).toBe(true);
    expect(r.adminPassword).toBe(s.env.get("ADMIN_PASSWORD"));
    expect(s.env.get("DATABASE_URL")).toBe(DB_URL + "?sslmode=require");
    expect(s.env.get("ADMIN_EMAIL")).toBe("owner@example.com");
    expect(s.env.get("NEXT_PUBLIC_APP_URL")).toBe("https://corner-shop.vercel.app");
    expect(s.env.get("BUILD_CORE_GATEWAY_TOKEN")).toMatch(/^bcg_/);
    expect(s.env.get("RAZORPAY_KEY_ID")).toBe("rzp_test_1");
    const sentFiles = s.calls.find((c) => c.url.pathname === "/v13/deployments")!.body.files.map((f: { file: string }) => f.file);
    expect(sentFiles).toContain("app/page.tsx");
    expect(sentFiles).toContain("app/sitemap.ts");
    expect(sentFiles).not.toContain(".env");
    expect(r.record).toMatchObject({ projectName: "corner-shop", vercelProjectId: "prj_1", neonProjectId: "proj-neon-1", deploymentId: "dpl_1", url: "https://corner-shop.vercel.app", region: "aws-ap-southeast-1" });
    const stored = JSON.stringify(d.store.rows) + JSON.stringify(publicView(r.record));
    for (const secret of [VERCEL_TOKEN, NEON_KEY, DB_URL, r.adminPassword!, s.env.get("SESSION_SECRET")!, s.env.get("BUILD_CORE_GATEWAY_TOKEN")!]) expect(stored).not.toContain(secret);
  });

  it("a deploy that cannot start leaves nothing behind: the new database and project are removed again", async () => {
    const s = services({ deployFails: true });
    await expect(startDeploy(input(), deps(s))).rejects.toThrow(/could not start the deployment/);
    expect(s.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/api/v2/projects/proj-neon-1")).toBe(true);
    expect(s.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/v9/projects/prj_1")).toBe(true);
    const n = services({ neonFails: true });
    await expect(startDeploy(input(), deps(n))).rejects.toThrow(/no room/);
    expect(n.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/v9/projects/prj_1")).toBe(true);
    await expect(startDeploy(input(), { ...deps(services()), neon: null })).rejects.toThrow(/Neon API key is needed/);
  });

  it("a later deploy reuses the project and database: no Neon call, the database, secret and admin are not touched", async () => {
    const s = services();
    const d = deps(s);
    await startDeploy(input(), d);
    const sessionSecret = s.env.get("SESSION_SECRET");
    s.calls.length = 0;
    const again = await startDeploy(input(), { ...d, neon: null });
    expect(again).toMatchObject({ firstDeploy: false, adminPassword: null });
    expect(s.calls.some((c) => c.url.hostname === "console.neon.tech")).toBe(false);
    const envCall = s.calls.find((c) => c.url.pathname === "/v10/projects/prj_1/env")!;
    expect(envCall.body.map((v: { key: string }) => v.key)).toEqual(["NEXT_PUBLIC_APP_URL", "BUILD_CORE_GATEWAY_URL", "BUILD_CORE_GATEWAY_TOKEN"]);
    expect(s.env.get("SESSION_SECRET")).toBe(sessionSecret);
    expect(d.store.rows).toHaveLength(1);
  });

  it("status: building, then live with a passing health check of the site", async () => {
    const s = services();
    const d = deps(s);
    const { record } = await startDeploy(input(), d);
    expect((await checkDeploy("u1", record.id, d)).record.status).toBe("BUILDING");
    s.setState("READY");
    const live = await checkDeploy("u1", record.id, d);
    expect(live.rebuilding).toBe(false);
    expect(live.record.health).toMatchObject({ ok: true, checks: [{ name: "home page", ok: true }, { name: "robots.txt", ok: true }, { name: "database", ok: true, detail: "connected" }] });
    await expect(checkDeploy("someone-else", record.id, d)).rejects.toThrow(/not found/);
  });

  it("a failed build shows its error and the end of the build log", async () => {
    const s = services({ state: "ERROR" });
    const d = deps(s);
    const { record } = await startDeploy(input(), d);
    const r = await checkDeploy("u1", record.id, d);
    expect(r.record.error).toMatch(/vercel-build" exited with 1/);
    expect(r.buildLog).toEqual(["Installing...", "Type error: x is not a number"]);
  });

  it("when Vercel gives the project another address, the address setting is fixed and the site is built once more", async () => {
    const s = services({ alias: "corner-shop-me1.vercel.app" });
    const d = deps(s);
    const { record } = await startDeploy(input(), d);
    s.setState("READY");
    const r = await checkDeploy("u1", record.id, d);
    expect(r.rebuilding).toBe(true);
    expect(s.env.get("NEXT_PUBLIC_APP_URL")).toBe("https://corner-shop-me1.vercel.app");
    expect(r.record).toMatchObject({ url: "https://corner-shop-me1.vercel.app", deploymentId: "dpl_2" });
    expect(s.calls.filter((c) => c.url.pathname === "/v13/deployments" && c.method === "POST").at(-1)!.body).toEqual({ name: "corner-shop", deploymentId: "dpl_1", target: "production" });
  });

  it("the health check explains Deployment Protection and a broken database", async () => {
    const prot = fakeNet((c) => (c.url.pathname === "/" ? { status: 401, text: "auth" } : { status: 401, text: "" }));
    const h1 = await healthCheck("https://corner-shop.vercel.app", prot.fetchFn);
    expect(h1.ok).toBe(false);
    expect(h1.checks[0].detail).toMatch(/Deployment Protection/);
    const nodb = fakeNet((c) => (c.url.pathname === "/" ? { text: "<html></html>" } : c.url.pathname === "/robots.txt" ? { text: "User-agent: *" } : { status: 500, json: {} }));
    expect((await healthCheck("https://corner-shop.vercel.app", nodb.fetchFn)).checks[2]).toEqual({ name: "database", ok: false, detail: "site settings answer 500" });
    const none = fakeNet(() => undefined);
    expect((await healthCheck("https://evil.example.com", none.fetchFn)).ok).toBe(false);
    expect(none.calls).toHaveLength(0); // never fetched
  });

  it("custom domain: an apex domain gets the A record and www. as a redirect; a re-check updates its state", async () => {
    const s = services();
    const d = deps(s);
    const { record } = await startDeploy(input(), d);
    const r = await connectDomain("u1", record.id, "Corner.in", d);
    expect(r.domain).toMatchObject({ name: "corner.in", verified: true, configured: false, records: [{ type: "A", name: "@", value: "76.76.21.21" }] });
    const adds = s.calls.filter((c) => c.url.pathname === "/v10/projects/prj_1/domains").map((c) => c.body);
    expect(adds).toEqual([{ name: "corner.in" }, { name: "www.corner.in", redirect: "corner.in", redirectStatusCode: 308 }]);
    const sub = await connectDomain("u1", record.id, "shop.corner.in", d);
    expect(sub.domain.records).toEqual([{ type: "CNAME", name: "shop", value: "cname.vercel-dns.com.", why: expect.any(String) }]);
    expect(sub.record.domains.map((x) => x.name)).toEqual(["corner.in", "shop.corner.in"]);
    await expect(connectDomain("u1", record.id, "x.vercel.app", d)).rejects.toThrow(/domain you own/);
    await expect(checkDomain("u1", record.id, "other.in", d)).rejects.toThrow(/not connected/);
    expect((await checkDomain("u1", record.id, "corner.in", d)).domain.name).toBe("corner.in");
  });

  it("no fake secret pattern leaks into a provider error", () => {
    expect(cleanMessage("key " + FAKE.stripeLive())).not.toContain(FAKE.stripeLive());
  });
});

describe("any host, any database", () => {
  it("every kind of host is listed: one-click, guided (with steps) or unsupported (with the reason)", async () => {
    const { HOSTS } = await import("@/lib/deploy/catalog");
    const ids = HOSTS.map((h) => h.id);
    for (const id of ["vercel", "netlify", "render", "railway", "heroku", "digitalocean", "koyeb", "flyio", "vps", "node-panel", "aws-cloud", "shared-php", "static-only"]) expect(ids).toContain(id);
    for (const h of HOSTS) {
      if (h.group === "guided") expect(h.steps.length, h.id).toBeGreaterThanOrEqual(4);
      if (h.group === "unsupported") expect(h.reason, h.id).toMatch(/Node\.js|server/);
    }
    expect(HOSTS.find((h) => h.id === "vps")!.covers).toMatch(/Hostinger VPS.*GoDaddy VPS/);
  });

  it("a pasted PostgreSQL URL is checked: scheme, host, user, database; private addresses only for the same server", async () => {
    const { checkPostgresUrl, maskDbUrl } = await import("@/lib/deploy/catalog");
    expect(checkPostgresUrl(DB_URL)).toEqual({ url: DB_URL });
    expect(checkPostgresUrl("postgres://u:p@db.example.com:5432/app?sslmode=require")).toHaveProperty("url");
    expect(checkPostgresUrl("mysql://u:p@h/db")).toEqual({ error: expect.stringMatching(/not a PostgreSQL URL.*choose its database type/) });
    expect(checkPostgresUrl("postgresql://u:p@db.example.com")).toEqual({ error: expect.stringMatching(/no database name/) });
    expect(checkPostgresUrl("postgresql://db.example.com/app")).toEqual({ error: expect.stringMatching(/no user name/) });
    expect(checkPostgresUrl("hello")).toEqual({ error: expect.stringMatching(/not a connection URL/) });
    expect(checkPostgresUrl("postgresql://u:p@localhost:5432/app")).toEqual({ error: expect.stringMatching(/private address/) });
    expect(checkPostgresUrl("postgresql://u:p@192.168.1.5/app")).toHaveProperty("error");
    expect(checkPostgresUrl("postgresql://u:p@localhost:5432/app", { allowPrivate: true })).toHaveProperty("url");
    expect(maskDbUrl(DB_URL)).toBe("postgresql://owner:***@ep-cool-1.ap-southeast-1.aws.neon.tech/neondb");
  });

  it("one-click with the person's own database: no Neon at all, and their database is never deleted on failure", async () => {
    const s = services();
    const own = "postgresql://me:" + "q".repeat(10) + "@db.supabase.co:5432/postgres";
    const r = await startDeploy(input({ database: { mode: "url", url: own } }), { ...deps(s), neon: null });
    expect(s.env.get("DATABASE_URL")).toBe(own);
    expect(r.record.neonProjectId).toBeNull();
    expect(s.calls.some((c) => c.url.hostname === "console.neon.tech")).toBe(false);
    const f = services({ deployFails: true });
    await expect(startDeploy(input({ database: { mode: "url", url: own } }), { ...deps(f), neon: null })).rejects.toThrow();
    expect(f.calls.some((c) => c.url.hostname === "console.neon.tech")).toBe(false);
    expect(f.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/v9/projects/prj_1")).toBe(true);
  });

  it("the deploy kit: a ready settings block with fresh secrets, the host's steps and honest notes", async () => {
    const { buildKit, cleanSiteUrl, envBlock } = await import("@/lib/deploy/kit");
    const { hostById } = await import("@/lib/deploy/catalog");
    const vps = hostById("vps")!;
    const kit = buildKit({ host: vps, databaseUrl: null, adminEmail: "o@x.in", siteUrl: cleanSiteUrl(""), gateway: { url: "https://g/api/gateway/v1", token: "bcg_t" }, own: [{ key: "RAZORPAY_KEY_ID", value: 'rz"p' }] });
    expect(kit.env).not.toMatch(/^DATABASE_URL/m); // the VPS uses the database in docker-compose.yml
    const secretLine = kit.env.split("\n").find((l) => l.startsWith("SESSION_" + "SECRET="))!;
    expect(secretLine.split('"')[1]).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(kit.env).toContain(`ADMIN_PASSWORD="${kit.adminPassword}"`);
    expect(kit.env).toContain('NEXT_PUBLIC_APP_URL="https://your-domain.com"');
    expect(kit.env).toContain('RAZORPAY_KEY_ID="rz\\"p"');
    expect(kit.steps.join(" ")).toMatch(/docker compose up -d --build/);
    expect(kit.notes.join(" ")).toMatch(/Replace https:\/\/your-domain\.com/);
    expect(kit.notes.join(" ")).toMatch(/stop after 7 days/);
    const render = buildKit({ host: hostById("render")!, databaseUrl: DB_URL, adminEmail: "o@x.in", siteUrl: cleanSiteUrl("myclinic.in/"), gateway: null, own: [] });
    expect(render.env).toContain(`DATABASE_URL="${DB_URL}"`);
    expect(render.env).toContain('NEXT_PUBLIC_APP_URL="https://myclinic.in"');
    expect(render.steps[0]).toMatch(/Push the project to GitHub/);
    expect(cleanSiteUrl("http://203.0.113.5:3000")).toBe("http://203.0.113.5:3000");
    expect(cleanSiteUrl("javascript:alert(1)")).toBe("https://your-domain.com");
    expect(envBlock([{ key: "A", value: "x\\y" }])).toBe('A="x\\\\y"\n');
  });

  it("docker compose reads the person's .env and uses their own database when DATABASE_URL is set", async () => {
    const { scaffoldFiles } = await import("@/lib/scaffold");
    const compose = scaffoldFiles("Shop").find((f) => f.path === "docker-compose.yml")!.content;
    expect(compose).toContain("env_file: .env");
    expect(compose).toContain("DATABASE_URL: ${DATABASE_URL:-postgresql://app:app@db:5432/app}");
  });
});
