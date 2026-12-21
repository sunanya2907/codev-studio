// One-click deploy to Render, Railway, Heroku and DigitalOcean (lib/deploy/hosts, lib/deploy/host-service.ts), the GitHub push they
// build from, and the .tar.gz upload Heroku takes. All against fakes of the services: no account, no network.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hostAdapter, HOST_IDS } from "@/lib/deploy/hosts";
import { checkHostDeploy, checkHostDomain, connectHostDomain, startHostDeploy } from "@/lib/deploy/host-service";
import { neonClient } from "@/lib/deploy/neon";
import { startDeploy, type DeployRecord, type DeployStore } from "@/lib/deploy/service";
import { vercelClient } from "@/lib/deploy/vercel";
import { safeSiteUrl } from "@/lib/deploy/plan";
import { tarGz } from "@/lib/deploy/tar";
import { HOSTS } from "@/lib/deploy/catalog";
import type { HostId } from "@/lib/deploy/hosts/types";

type Call = { method: string; url: URL; headers: Record<string, string>; body: any };
type Reply = { status?: number; json?: unknown; text?: string };
const TOKEN = "tok_" + "h".repeat(30);
const GH = "ghp_" + "g".repeat(30);
const NEON = "napi_" + "n".repeat(24);
const DB_URL = "postgresql://owner:" + "s".repeat(12) + "@ep-x.ap-southeast-1.aws.neon.tech/neondb";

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
    }
    calls.push({ method: init?.method ?? "GET", url, headers, body });
    const r = route({ method: init?.method ?? "GET", url, headers, body }) ?? { status: 404, json: { message: "not found" } };
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

/** GitHub, Neon, the four hosts and the live sites, behaving like their APIs for one site. */
function world(opts: { hostState?: string; renderUrl?: string; failCreate?: boolean } = {}) {
  let state = opts.hostState ?? "building";
  const env: Record<string, string> = {};
  const net = fakeNet((c) => {
    const h = c.url.hostname;
    const p = c.url.pathname;
    if (h === "api.github.com") {
      if (p === "/user") return { json: { login: "asha" } };
      if (p === "/user/repos") return { status: 201, json: { html_url: "https://github.com/asha/" + c.body.name, default_branch: "main" } };
      if (/\/git\/ref\/heads\/main$/.test(p)) return { json: { object: { sha: "parent1" } } };
      if (/\/git\/trees$/.test(p)) return { status: 201, json: { sha: "tree1" } };
      if (/\/git\/commits$/.test(p)) return { status: 201, json: { sha: "commit1" } };
      if (/\/git\/refs\/heads\/main$/.test(p)) return { json: {} };
    }
    if (h === "console.neon.tech") {
      if (p === "/api/v2/projects" && c.method === "POST") return { status: 201, json: { project: { id: "neon-1" }, connection_uris: [{ connection_uri: DB_URL }] } };
      if (c.method === "DELETE") return { json: {} };
    }
    if (h === "api.render.com") {
      if (p === "/v1/owners") return { json: [{ owner: { id: "own-1" } }] };
      if (p === "/v1/services" && c.method === "POST") {
        if (opts.failCreate) return { status: 400, json: { message: "repo not accessible from GitHub" } };
        for (const v of c.body.envVars) env[v.key] = v.value;
        return { status: 201, json: { service: { id: "srv-1", serviceDetails: { url: opts.renderUrl ?? "https://" + c.body.name + ".onrender.com" } }, deployId: "dep-1" } };
      }
      if (p === "/v1/services/srv-1" && c.method === "GET") return { json: { id: "srv-1", serviceDetails: { url: opts.renderUrl ?? "https://corner-shop.onrender.com" }, dashboardUrl: "https://dashboard.render.com/web/srv-1" } };
      if (p === "/v1/services/srv-1" && c.method === "DELETE") return { status: 204, text: "" };
      const ev = /^\/v1\/services\/srv-1\/env-vars\/(\w+)$/.exec(p);
      if (ev) return ((env[ev[1]] = c.body.value), { json: { key: ev[1], value: c.body.value } });
      if (p === "/v1/services/srv-1/deploys" && c.method === "POST") return { status: 201, json: { id: "dep-2", status: "created" } };
      if (/^\/v1\/services\/srv-1\/deploys\/dep-\d$/.test(p)) return { json: { status: state === "live" ? "live" : state === "failed" ? "build_failed" : "build_in_progress" } };
      if (p === "/v1/services/srv-1/custom-domains") return { status: 201, json: [{ id: "cd-1", name: c.body.name }] };
    }
    if (h === "backboard.railway.com") {
      const q: string = c.body.query;
      if (q.includes("me {")) return { json: { data: { me: { workspaces: [{ id: "ws-1" }] } } } };
      if (q.includes("projectCreate")) return { json: { data: { projectCreate: { id: "prj-1", environments: { edges: [{ node: { id: "env-1", name: "production" } }] } } } } };
      if (q.includes("serviceCreate")) {
        Object.assign(env, c.body.variables.input.variables);
        return opts.failCreate ? { json: { errors: [{ message: "Unable to access repo asha/corner-shop" }] } } : { json: { data: { serviceCreate: { id: "svc-1" } } } };
      }
      if (q.includes("serviceDomainCreate")) return { json: { data: { serviceDomainCreate: { domain: "corner-shop-production.up.railway.app" } } } };
      if (q.includes("variableCollectionUpsert")) return (Object.assign(env, c.body.variables.input.variables), { json: { data: { variableCollectionUpsert: true } } });
      if (q.includes("serviceInstanceRedeploy")) return { json: { data: { serviceInstanceRedeploy: true } } };
      if (q.includes("deployments(")) return { json: { data: { deployments: { edges: [{ node: { id: "d1", status: state === "live" ? "SUCCESS" : state === "failed" ? "FAILED" : "BUILDING", staticUrl: "corner-shop-production.up.railway.app" } }] } } } };
      if (q.includes("customDomainCreate")) return { json: { data: { customDomainCreate: { id: "cd", status: { dnsRecords: [{ hostlabel: "shop", requiredValue: "abc.up.railway.app", recordType: "DNS_RECORD_TYPE_CNAME" }] } } } } };
      if (q.includes("projectDelete")) return { json: { data: { projectDelete: true } } };
    }
    if (h === "api.heroku.com") {
      if (p === "/apps" && c.method === "POST") return { status: 201, json: { id: "app-1", name: c.body.name, web_url: "https://corner-shop-1a2b3c.herokuapp.com/" } };
      if (p === "/apps/app-1/config-vars") return (Object.assign(env, c.body), { json: env });
      if (p === "/sources") return { status: 201, json: { source_blob: { put_url: "https://s3.example-upload.com/put", get_url: "https://s3.example-upload.com/get" } } };
      if (p === "/apps/app-1/builds" && c.method === "POST") return { status: 201, json: { id: "b-1", status: "pending" } };
      if (p === "/apps/app-1/builds/b-1") return { json: { id: "b-1", status: state === "live" ? "succeeded" : state === "failed" ? "failed" : "pending" } };
      if (p === "/apps/app-1" && c.method === "GET") return { json: { id: "app-1", name: "corner-shop", web_url: "https://corner-shop-1a2b3c.herokuapp.com/" } };
      if (p === "/apps/app-1/domains") return { status: 201, json: { hostname: c.body.hostname, cname: "shiny-1.herokudns.com" } };
    }
    if (h === "s3.example-upload.com") return { text: "" };
    if (h === "api.digitalocean.com") {
      if (p === "/v2/apps" && c.method === "POST") {
        for (const v of c.body.spec.services[0].envs) env[v.key] = v.value;
        return { json: { app: { id: "do-1", pending_deployment: { id: "pd-1" } } } };
      }
      if (p === "/v2/apps/do-1" && c.method === "GET") return { json: { app: { id: "do-1", live_url: state === "live" ? "https://corner-shop-abc12.ondigitalocean.app" : null, default_ingress: "https://corner-shop-abc12.ondigitalocean.app", spec: { name: "corner-shop", services: [{ name: "web", envs: Object.entries(env).map(([key, value]) => ({ key, value })) }] } } } };
      if (p === "/v2/apps/do-1" && c.method === "PUT") return (c.body.spec.services[0].envs.forEach((v: { key: string; value: string }) => (env[v.key] = v.value)), { json: { app: { id: "do-1" } } });
      if (p === "/v2/apps/do-1/deployments" && c.method === "GET") return { json: { deployments: [{ id: "pd-1", phase: state === "live" ? "ACTIVE" : state === "failed" ? "ERROR" : "BUILDING" }] } };
      if (p === "/v2/apps/do-1/deployments" && c.method === "POST") return { json: { deployment: { id: "pd-2", phase: "PENDING_BUILD" } } };
    }
    if (/\.(onrender\.com|up\.railway\.app|herokuapp\.com|ondigitalocean\.app)$/.test(h) || h === "shop.corner.in") {
      if (p === "/") return { text: "<!doctype html><html><body>Shop</body></html>" };
      if (p === "/robots.txt") return { text: "User-agent: *" };
      if (p === "/api/settings") return { json: { settings: {} } };
    }
    return undefined;
  });
  return { ...net, env, setState: (s: string) => (state = s) };
}

function memoryStore(): DeployStore & { rows: DeployRecord[] } {
  const rows: DeployRecord[] = [];
  return {
    rows,
    find: async (u, h) => rows.find((r) => r.userId === u && r.historyId === h) ?? null,
    get: async (u, id) => rows.find((r) => r.userId === u && r.id === id) ?? null,
    async save(rec) {
      const i = rows.findIndex((r) => r.userId === rec.userId && r.historyId === rec.historyId);
      const full = { ...rec, id: i >= 0 ? rows[i].id : "dep_" + (rows.length + 1) } as DeployRecord;
      if (i >= 0) rows[i] = full;
      else rows.push(full);
      return full;
    },
  };
}

const files = [
  { path: "package.json", content: '{"name":"corner-shop"}' },
  { path: "app/page.tsx", content: "export default function H() { return <main><h1>Shop</h1></main>; }" },
  { path: ".env", content: "SECRET=1" },
];
const input = (over = {}) => ({ userId: "u1", historyId: "h1", files, projectName: "corner-shop", region: "", adminEmail: "o@x.in", ownKeys: [], ...over });
const deps = (id: HostId, w: ReturnType<typeof world>, store = memoryStore()) => ({
  store,
  host: hostAdapter(id, TOKEN, w.fetchFn),
  neon: neonClient(NEON, w.fetchFn),
  github: { token: GH, isPrivate: true, fetchFn: w.fetchFn },
  trialKey: async () => ({ url: "https://bc.example/api/gateway/v1", token: "bcg_" + "t".repeat(64) }),
  fetchFn: w.fetchFn,
});

describe("every one-click host: deploy, follow the build, check the live site", () => {
  for (const id of HOST_IDS) {
    it(`${id}: database, ${id === "heroku" ? "code upload" : "GitHub repository"}, settings, build, live with a passing health check; no secret stored`, async () => {
      const w = world();
      const d = deps(id, w);
      const r = await startHostDeploy(input(), d);
      expect(r.firstDeploy).toBe(true);
      expect(w.env.DATABASE_URL).toBe(DB_URL + "?sslmode=require");
      expect(w.env.ADMIN_PASSWORD).toBe(r.adminPassword);
      expect(w.env.SESSION_SECRET!.length).toBeGreaterThanOrEqual(40);
      expect(w.env.BUILD_CORE_GATEWAY_TOKEN).toMatch(/^bcg_/);
      const usedGitHub = w.calls.some((c) => c.url.hostname === "api.github.com");
      expect(usedGitHub).toBe(id !== "heroku");
      if (usedGitHub) {
        const tree = w.calls.find((c) => /\/git\/trees$/.test(c.url.pathname))!.body.tree.map((t: { path: string }) => t.path);
        expect(tree).toContain("app/page.tsx");
        expect(tree).not.toContain(".env");
        expect(w.calls.find((c) => c.url.pathname === "/user/repos")!.body).toMatchObject({ name: "corner-shop", private: true });
      }
      w.setState("live");
      let s = await checkHostDeploy("u1", r.record.id, d);
      if (s.rebuilding) {
        expect(w.env.NEXT_PUBLIC_APP_URL).toBe(s.record.url);
        s = await checkHostDeploy("u1", r.record.id, d);
      }
      expect(s.record.status).toBe("READY");
      expect(s.record.health).toMatchObject({ ok: true });
      expect(s.record.url).toMatch(/\.(onrender\.com|up\.railway\.app|herokuapp\.com|ondigitalocean\.app)$/);
      const stored = JSON.stringify(d.store.rows);
      for (const secret of [TOKEN, GH, NEON, DB_URL, r.adminPassword!, w.env.SESSION_SECRET!]) expect(stored).not.toContain(secret);
    });
  }

  it("the token goes only in the Authorization header, never in a URL", async () => {
    const w = world();
    for (const id of HOST_IDS) await startHostDeploy(input({ historyId: "h-" + id }), deps(id, w));
    for (const c of w.calls.filter((x) => !/example-upload/.test(x.url.hostname))) {
      expect(c.url.toString()).not.toContain(TOKEN);
      expect(c.headers.authorization).toMatch(/^Bearer /);
    }
    const heroku = w.calls.filter((c) => c.url.hostname === "api.heroku.com");
    expect(heroku.every((c) => c.headers.accept === "application/vnd.heroku+json; version=3")).toBe(true);
  });

  it("Render: Docker runtime, the paid Starter plan (its API cannot create free services), the chosen region, no double builds", async () => {
    const w = world();
    await startHostDeploy(input({ region: "singapore" }), deps("render", w));
    const c = w.calls.find((x) => x.url.pathname === "/v1/services")!;
    expect(c.body).toMatchObject({ type: "web_service", ownerId: "own-1", repo: "https://github.com/asha/corner-shop", branch: "main", autoDeployTrigger: "off", serviceDetails: { runtime: "docker", plan: "starter", region: "singapore" } });
    expect(HOSTS.find((h) => h.id === "render")!.cost).toMatch(/\$7\/month.*cannot create free services/);
  });

  it("Heroku: the upload is a real .tar.gz of the project, without the secrets file", async () => {
    const w = world();
    let uploaded: Uint8Array | null = null;
    const spy = (async (u: RequestInfo | URL, init?: RequestInit) => {
      if (String(u).includes("example-upload.com/put")) uploaded = init?.body as Uint8Array;
      return w.fetchFn(u, init);
    }) as typeof fetch;
    const r = await startHostDeploy(input(), { ...deps("heroku", w), host: hostAdapter("heroku", TOKEN, spy) });
    expect(r.record.url).toBe("https://corner-shop-1a2b3c.herokuapp.com");
    expect(w.env.NEXT_PUBLIC_APP_URL).toBe("https://corner-shop-1a2b3c.herokuapp.com"); // known before the first build
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-tar-"));
    fs.writeFileSync(path.join(dir, "s.tgz"), Buffer.from(uploaded!));
    const list = execFileSync("tar", ["-tzf", "s.tgz"], { cwd: dir, encoding: "utf8" }).trim().split(/\r?\n/).sort();
    expect(list).toEqual(["app/page.tsx", "package.json"]);
    execFileSync("tar", ["-xzf", "s.tgz"], { cwd: dir });
    expect(fs.readFileSync(path.join(dir, "app/page.tsx"), "utf8")).toBe(files[1].content);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("tar: long paths use the ustar prefix and unpack correctly", () => {
    const deep = "app/" + "very-long-folder-name/".repeat(6) + "page.tsx";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-tar-"));
    fs.writeFileSync(path.join(dir, "x.tgz"), tarGz([{ path: deep, content: "ok ✓" }]));
    execFileSync("tar", ["-xzf", "x.tgz"], { cwd: dir });
    expect(fs.readFileSync(path.join(dir, deep), "utf8")).toBe("ok ✓");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("when the host gives another address than planned, the address setting is fixed and the site built again (Render)", async () => {
    const w = world({ renderUrl: "https://corner-shop-x7k2.onrender.com" });
    const d = deps("render", w);
    const r = await startHostDeploy(input(), d);
    expect(w.env.NEXT_PUBLIC_APP_URL).toBe("https://corner-shop.onrender.com"); // the first build uses the expected address
    w.setState("live");
    const s = await checkHostDeploy("u1", r.record.id, d);
    expect(s.rebuilding).toBe(true);
    expect(w.env.NEXT_PUBLIC_APP_URL).toBe("https://corner-shop-x7k2.onrender.com");
    expect(w.calls.some((c) => c.url.pathname === "/v1/services/srv-1/deploys" && c.method === "POST")).toBe(true);
    const after = await checkHostDeploy("u1", r.record.id, d); // built with the right address now: health check
    expect(after.rebuilding).toBe(false);
    expect(after.record.health).toMatchObject({ ok: true });
  });

  it("a failed build reports the error and where the log is", async () => {
    const w = world({ hostState: "failed" });
    const d = deps("digitalocean", w);
    const r = await startHostDeploy(input(), d);
    const s = await checkHostDeploy("u1", r.record.id, d);
    expect(s.record.status).toBe("ERROR");
    expect(s.record.error).toMatch(/Activity/);
    expect(s.dashboardUrl).toBe("https://cloud.digitalocean.com/apps/do-1");
  });

  it("a host that cannot read the repository: clear advice, and the new database and project are removed again", async () => {
    const w = world({ failCreate: true });
    await expect(startHostDeploy(input(), deps("render", w))).rejects.toThrow(/Render cannot read the GitHub repository.*connect your GitHub account/);
    expect(w.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/api/v2/projects/neon-1")).toBe(true);
    const r = world({ failCreate: true });
    await expect(startHostDeploy(input(), deps("railway", r))).rejects.toThrow(/Install Railway's GitHub app/);
    expect(r.calls.some((c) => c.url.hostname === "backboard.railway.com" && String(c.body.query).includes("projectDelete"))).toBe(true);
  });

  it("if anything fails after the host created the site, the site and the new database are removed again", async () => {
    const w = world();
    const broken = { ...memoryStore(), save: async () => { throw new Error("database down"); } };
    await expect(startHostDeploy(input(), { ...deps("heroku", w), store: broken })).rejects.toThrow(/database down/);
    expect(w.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/apps/app-1")).toBe(true);
    expect(w.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/api/v2/projects/neon-1")).toBe(true);
  });

  it("DigitalOcean: GitHub source, Dockerfile, port 3000, Bangalore, every setting stored as a secret", async () => {
    const w = world();
    await startHostDeploy(input({ region: "blr" }), deps("digitalocean", w));
    const spec = w.calls.find((c) => c.url.pathname === "/v2/apps" && c.method === "POST")!.body.spec;
    expect(spec).toMatchObject({ region: "blr", services: [{ github: { repo: "asha/corner-shop", branch: "main", deploy_on_push: false }, dockerfile_path: "Dockerfile", http_port: 3000 }] });
    expect(spec.services[0].envs.every((e: { type: string; scope: string }) => e.type === "SECRET" && e.scope === "RUN_AND_BUILD_TIME")).toBe(true);
  });

  it("missing tokens are explained; a build on one host is not silently moved to another", async () => {
    const w = world();
    await expect(startHostDeploy(input(), { ...deps("railway", w), github: null })).rejects.toThrow(/GitHub token/);
    await expect(startHostDeploy(input({ database: { mode: "url", url: DB_URL } }), { ...deps("heroku", w), github: null, neon: null })).resolves.toMatchObject({ firstDeploy: true });
    const store = memoryStore();
    await startHostDeploy(input(), deps("heroku", w, store));
    await expect(startHostDeploy(input(), deps("render", w, store))).rejects.toThrow(/already deployed on heroku/);
    await expect(startDeploy({ ...input(), region: undefined }, { store, vercel: vercelClient({ token: TOKEN }, w.fetchFn), neon: neonClient(NEON, w.fetchFn) })).rejects.toThrow(/already deployed on heroku/);
  });

  it("a later deploy: one more commit, updated settings, a new build; no new database, the secrets stay", async () => {
    const w = world();
    const d = deps("render", w);
    await startHostDeploy(input(), d);
    const secret = w.env.SESSION_SECRET;
    w.calls.length = 0;
    const again = await startHostDeploy(input(), { ...d, neon: null });
    expect(again).toMatchObject({ firstDeploy: false, adminPassword: null });
    expect(w.calls.some((c) => c.url.hostname === "console.neon.tech" || c.url.pathname === "/user/repos")).toBe(false);
    expect(w.calls.some((c) => /\/git\/commits$/.test(c.url.pathname))).toBe(true);
    expect(w.calls.some((c) => c.url.pathname === "/v1/services/srv-1/deploys" && c.method === "POST")).toBe(true);
    expect(w.env.SESSION_SECRET).toBe(secret);
  });

  it("custom domains: the DNS records each host asks for; 'check again' opens https://<domain> itself", async () => {
    const w = world();
    const expectRecords: Record<HostId, unknown> = {
      render: [{ type: "CNAME", name: "shop", value: "corner-shop.onrender.com" }],
      railway: [{ type: "CNAME", name: "shop", value: "abc.up.railway.app" }],
      heroku: [{ type: "CNAME", name: "shop", value: "shiny-1.herokudns.com" }],
      digitalocean: [{ type: "CNAME", name: "shop", value: "corner-shop-abc12.ondigitalocean.app" }],
    };
    for (const id of HOST_IDS) {
      const d = deps(id, w);
      const { record } = await startHostDeploy(input({ historyId: "dom-" + id }), d);
      const r = await connectHostDomain("u1", record.id, "Shop.Corner.in", d);
      expect(r.domain.records).toMatchObject(expectRecords[id] as object[]);
      const again = await checkHostDomain("u1", record.id, "shop.corner.in", d);
      expect(again.domain).toMatchObject({ name: "shop.corner.in", configured: true });
    }
    const d = deps("render", w);
    const { record } = await startHostDeploy(input({ historyId: "apex" }), d);
    expect((await connectHostDomain("u1", record.id, "corner.in", d)).domain.records[0]).toMatchObject({ type: "A", name: "@", value: "216.24.57.1" });
  });

  it("the health check accepts exactly the hosts' own addresses", () => {
    for (const u of ["https://a.onrender.com", "https://a.up.railway.app", "https://a.herokuapp.com", "https://a.ondigitalocean.app", "https://a.vercel.app"]) expect(safeSiteUrl(u), u).not.toBeNull();
    for (const u of ["https://onrender.com.evil.com", "https://a.railway.app", "https://herokuapp.com.example"]) expect(safeSiteUrl(u), u).toBeNull();
  });

  it("the catalog: five one-click hosts, each with where to get its token; the GitHub ones say so", () => {
    const one = HOSTS.filter((h) => h.group === "oneclick").map((h) => h.id);
    expect(one).toEqual(["vercel", "render", "railway", "heroku", "digitalocean"]);
    for (const h of HOSTS.filter((x) => x.group === "oneclick" && x.id !== "vercel")) {
      expect(h.token?.url, h.id).toMatch(/^https:\/\//);
      expect(!!h.fromGitHub, h.id).toBe(h.id !== "heroku");
    }
  });
});
