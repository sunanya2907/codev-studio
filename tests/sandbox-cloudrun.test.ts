// Google is simulated: a fake fetch that behaves like Cloud Storage and the Cloud Run Admin API (v2) as documented, including
// a "runner" that reads its input and writes its report when the execution completes. What is NOT proven here is that the real
// services accept these requests; that needs a real project (see sandbox/README.md for the check).
import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { SandboxError, type RunnerReport } from "@/lib/build/verify-types";
import { createCloudRunSandbox } from "@/lib/sandbox/cloudrun";
import { createGcpAuth, parseServiceAccount, signJwt } from "@/lib/sandbox/gcp";
import { sandboxFromEnv } from "@/lib/sandbox";

const REPORT: RunnerReport = { version: 1, ok: true, degraded: false, durationMs: 9, node: "v22", files: 2, steps: [{ name: "build", status: "ok", ms: 1, output: "" }], pages: [] };
const CFG = { project: "my-proj", region: "asia-south1", job: "verify-job", bucket: "my-bucket", timeoutSec: 600, pollMs: 1 };
const files = [{ path: "app/page.tsx", content: "hello" }, { path: "package.json", content: "{}" }];

type Opts = { pollsBeforeDone?: number; report?: unknown | null; failedCount?: number; failures?: { match: RegExp; status: number; times: number }[]; opMetadataName?: boolean; /** what the runner has written to its progress file by poll 1, 2, 3 ... */ progress?: unknown[] };
function fakeGoogle(o: Opts = {}) {
  const log: { method: string; url: string; auth?: string; body?: unknown }[] = [];
  const objects = new Map<string, Buffer>();
  const failures = (o.failures ?? []).map((f) => ({ ...f }));
  let polls = 0;
  const exec = "projects/my-proj/locations/asia-south1/jobs/verify-job/executions/exec-1";
  let outObject = "";
  let progressObject = "";
  const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const f = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = init.body instanceof Uint8Array ? init.body : typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    log.push({ method, url, auth: headers.Authorization, body: init.body instanceof Uint8Array ? `<${init.body.length} bytes>` : body });
    const fail = failures.find((x) => x.times > 0 && x.match.test(`${method} ${url}`));
    if (fail) {
      fail.times--;
      return respond({ error: { message: "simulated" } }, fail.status);
    }
    if (method === "POST" && url.startsWith("https://storage.googleapis.com/upload/storage/v1/b/my-bucket/o?uploadType=media&name=")) {
      objects.set(decodeURIComponent(url.split("name=")[1]), Buffer.from(init.body as Uint8Array));
      return respond({});
    }
    if (method === "POST" && url.endsWith("/jobs/verify-job:run")) {
      const env = body.overrides.containerOverrides[0].env as { name: string; value: string }[];
      outObject = env.find((e) => e.name === "RUNNER_OUT_URI")!.value.replace("gs://my-bucket/", "");
      progressObject = env.find((e) => e.name === "RUNNER_PROGRESS_URI")?.value.replace("gs://my-bucket/", "") ?? "";
      return respond(o.opMetadataName === false ? { name: "projects/my-proj/locations/asia-south1/operations/op-1" } : { name: "projects/my-proj/locations/asia-south1/operations/op-1", metadata: { "@type": "type.googleapis.com/google.cloud.run.v2.Execution", name: exec } });
    }
    if (method === "GET" && url.includes("/operations/op-1")) return respond({ done: true, response: { "@type": "type.googleapis.com/google.cloud.run.v2.Execution", name: exec } });
    if (method === "GET" && url.endsWith(exec)) {
      polls++;
      const written = o.progress?.[Math.min(polls, o.progress.length) - 1];
      if (progressObject && written !== undefined) objects.set(progressObject, Buffer.from(JSON.stringify(written))); // the running container updates its progress file
      if (polls <= (o.pollsBeforeDone ?? 2)) return respond({ name: exec, runningCount: 1 });
      if (o.report !== null) objects.set(outObject, Buffer.from(JSON.stringify(o.report ?? REPORT))); // the container wrote its report before it finished
      return respond({ name: exec, completionTime: "2026-12-12T10:00:00Z", succeededCount: o.failedCount ? 0 : 1, failedCount: o.failedCount ?? 0, logUri: "https://console.cloud.google.com/logs/x" });
    }
    if (method === "GET" && url.includes("/storage/v1/b/my-bucket/o/") && url.endsWith("?alt=media")) {
      const obj = objects.get(decodeURIComponent(url.split("/o/")[1].replace("?alt=media", "")));
      return obj ? new Response(new Uint8Array(obj), { status: 200 }) : respond({ error: { message: "Not Found" } }, 404);
    }
    if (method === "DELETE" && url.includes("/storage/v1/b/my-bucket/o/")) {
      objects.delete(decodeURIComponent(url.split("/o/")[1]));
      return new Response(null, { status: 204 });
    }
    if (method === "POST" && url.endsWith(":cancel")) return respond({});
    return respond({ error: { message: `unexpected ${method} ${url}` } }, 500);
  }) as unknown as typeof fetch;
  return { fetch: f, log, objects, exec };
}

const make = (g: ReturnType<typeof fakeGoogle>, cfg = CFG) => createCloudRunSandbox(cfg, { auth: { getToken: async () => "tok-1" }, fetch: g.fetch, sleep: async () => {}, newId: () => "id1" });

describe("Cloud Run sandbox", () => {
  it("uploads, runs the job with the file locations, waits, downloads the report and cleans up", async () => {
    const g = fakeGoogle();
    const report = await make(g).verify({ files, round: 0 });
    expect(report).toEqual(REPORT);

    const seq = g.log.map((l) => `${l.method} ${l.url.replace("https://", "").split("?")[0]}`);
    expect(seq[0]).toBe("POST storage.googleapis.com/upload/storage/v1/b/my-bucket/o");
    expect(seq[1]).toBe("POST run.googleapis.com/v2/projects/my-proj/locations/asia-south1/jobs/verify-job:run");
    expect(seq.filter((s) => s.endsWith("executions/exec-1")).length).toBe(3); // 2 running + 1 completed
    expect(seq.filter((s) => s.startsWith("DELETE")).length).toBe(2); // input and report are removed
    expect(g.objects.size).toBe(0);
    for (const l of g.log) expect(l.auth).toBe("Bearer tok-1");

    const run = g.log[1].body as { overrides: { taskCount: number; timeout: string; containerOverrides: { env: { name: string; value: string }[] }[] } };
    expect(run.overrides.taskCount).toBe(1);
    expect(run.overrides.timeout).toBe("600s");
    const env = Object.fromEntries(run.overrides.containerOverrides[0].env.map((e) => [e.name, e.value]));
    expect(env.RUNNER_IN_URI).toBe("gs://my-bucket/verify/id1/project.json.gz");
    expect(env.RUNNER_OUT_URI).toBe("gs://my-bucket/verify/id1/report.json");
    expect(Number(env.RUNNER_TIMEOUT_MS)).toBeLessThan(600_000);
    expect(Object.keys(env).sort()).toEqual(["RUNNER_IN_URI", "RUNNER_OUT_URI", "RUNNER_TIMEOUT_MS"]); // no secrets travel to the container
  });

  it("the uploaded file is the gzipped project the runner expects", async () => {
    const g = fakeGoogle();
    let captured: Buffer | undefined;
    const inner = g.fetch;
    const spy = (async (u: string, i: RequestInit) => {
      if (String(u).includes("uploadType=media")) captured = Buffer.from(i.body as Uint8Array);
      return inner(u, i);
    }) as unknown as typeof fetch;
    await createCloudRunSandbox(CFG, { auth: { getToken: async () => "t" }, fetch: spy, sleep: async () => {}, newId: () => "id1" }).verify({ files, round: 0 });
    expect(JSON.parse(gunzipSync(captured!).toString())).toEqual({ files });
  });

  it("finds the execution through the operation when the start response does not carry it", async () => {
    const g = fakeGoogle({ opMetadataName: false });
    expect(await make(g).verify({ files, round: 0 })).toEqual(REPORT);
  });

  it("a container that failed without writing a report is a sandbox failure with the log link", async () => {
    const g = fakeGoogle({ report: null, failedCount: 1 });
    const e = await make(g).verify({ files, round: 0 }).catch((x) => x);
    expect(e).toBeInstanceOf(SandboxError);
    expect(e.message).toMatch(/container failed.*logs: https:\/\/console\.cloud\.google\.com/);
    expect(g.objects.size).toBe(0); // still cleaned up
  });

  it("a report with a failing project is returned as a report (the project failing is not a sandbox failure)", async () => {
    const failing = { ...REPORT, ok: false, steps: [{ name: "typecheck", status: "failed", ms: 1, output: "app/page.tsx(1,1): error TS2304: x" }] };
    expect(await make(fakeGoogle({ report: failing })).verify({ files, round: 0 })).toMatchObject({ ok: false });
  });

  it("retries rate limits and server errors, then gives up with a clear message", async () => {
    const g = fakeGoogle({ failures: [{ match: /POST .*:run$/, status: 503, times: 2 }] });
    expect(await make(g).verify({ files, round: 0 })).toEqual(REPORT);
    expect(g.log.filter((l) => l.url.endsWith(":run")).length).toBe(3);

    const down = fakeGoogle({ failures: [{ match: /:run$/, status: 503, times: 10 }] });
    const e = await make(down).verify({ files, round: 0 }).catch((x) => x);
    expect(e).toMatchObject({ transient: true });
    expect(e.message).toMatch(/start job: HTTP 503/);
    expect(down.objects.size).toBe(0); // the uploaded project is removed even when the job never started
  });

  it("a permission problem is permanent and explains the roles", async () => {
    const g = fakeGoogle({ failures: [{ match: /POST .*upload/, status: 403, times: 10 }] });
    const e = await make(g).verify({ files, round: 0 }).catch((x) => x);
    expect(e).toMatchObject({ transient: false });
    expect(e.message).toMatch(/HTTP 403.*roles/);
    expect(g.log.filter((l) => l.url.includes("upload")).length).toBe(1); // not retried
  });

  it("a wrong job or project name explains what to check", async () => {
    const g = fakeGoogle({ failures: [{ match: /:run$/, status: 404, times: 10 }] });
    expect((await make(g).verify({ files, round: 0 }).catch((x) => x)).message).toMatch(/HTTP 404.*GCP_PROJECT/);
  });

  it("stops waiting after the timeout, cancels the execution (so it stops costing money) and cleans up", async () => {
    const g = fakeGoogle({ pollsBeforeDone: 1_000_000 });
    let t = 0;
    const sb = createCloudRunSandbox({ ...CFG, timeoutSec: 120 }, { auth: { getToken: async () => "t" }, fetch: g.fetch, now: () => t, sleep: async (ms) => void (t += ms * 60_000), newId: () => "id1" });
    const e = await sb.verify({ files, round: 0 }).catch((x) => x);
    expect(e.message).toMatch(/did not finish within 120 seconds/);
    expect(g.log.some((l) => l.url.endsWith(`${g.exec}:cancel`))).toBe(true);
    expect(g.objects.size).toBe(0);
  });

  it("the check's time is limited by the build's deadline", async () => {
    const g = fakeGoogle();
    await make(g).verify({ files, round: 0, deadline: Date.now() + 200_000 });
    const body = g.log.find((l) => l.url.endsWith(":run"))!.body as { overrides: { timeout: string } };
    expect(Number.parseInt(body.overrides.timeout)).toBeLessThanOrEqual(200);
  });

  it("with a progress listener: reads the runner's progress file while it waits, passes new steps on, and removes the file", async () => {
    const g = fakeGoogle({
      pollsBeforeDone: 3,
      progress: [
        { steps: [{ name: "install", status: "working" }] },
        { steps: [{ name: "install", status: "ok", ms: 50_000 }, { name: "typecheck", status: "working" }] },
        { steps: [{ name: "install", status: "ok", ms: 50_000 }, { name: "typecheck", status: "ok", ms: 9000 }, { name: "build", status: "working" }, { name: "evil", status: "rm -rf" }] },
      ],
    });
    const seen: unknown[] = [];
    expect(await make(g).verify({ files, round: 0, onStep: (s) => seen.push(s) })).toEqual(REPORT);
    expect(seen).toEqual([
      { name: "install", status: "working" },
      { name: "install", status: "ok", ms: 50_000 },
      { name: "typecheck", status: "working" },
      { name: "typecheck", status: "ok", ms: 9000 },
      { name: "build", status: "working" },
    ]);
    const run = g.log.find((l) => l.url.endsWith(":run"))!.body as { overrides: { containerOverrides: { env: { name: string; value: string }[] }[] } };
    const env = Object.fromEntries(run.overrides.containerOverrides[0].env.map((e) => [e.name, e.value]));
    expect(env.RUNNER_PROGRESS_URI).toBe("gs://my-bucket/verify/id1/progress.json");
    expect(g.log.filter((l) => l.method === "DELETE").length).toBe(3); // input, report and progress file
    expect(g.objects.size).toBe(0);
  });

  it("a progress file that cannot be read never changes the check", async () => {
    const g = fakeGoogle({ progress: [{ steps: [{ name: "install", status: "working" }] }], failures: [{ match: /^GET .*progress\.json/, status: 500, times: 100 }] });
    const seen: unknown[] = [];
    expect(await make(g).verify({ files, round: 0, onStep: (s) => seen.push(s) })).toEqual(REPORT);
    expect(seen).toEqual([]);
    expect(g.log.filter((l) => l.url.includes("progress.json") && l.method === "GET").length).toBe(2); // one try per poll, no retries
    const listenerFails = fakeGoogle({ progress: [{ steps: [{ name: "install", status: "working" }] }] });
    expect(await make(listenerFails).verify({ files, round: 0, onStep: () => { throw new Error("listener failed"); } })).toEqual(REPORT);
  });

  it("requires a database in the sandbox and names its region", () => {
    const sb = make(fakeGoogle());
    expect(sb.requiresDatabase).toBe(true);
    expect(sb.name).toBe("cloudrun:asia-south1");
  });
});

describe("Google sign-in", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const sa = { client_email: "runner@my-proj.iam.gserviceaccount.com", private_key: privateKey };

  it("signs a valid RS256 JWT with the right claims", () => {
    const jwt = signJwt(sa, "https://www.googleapis.com/auth/cloud-platform", 1_800_000_000);
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: "https://oauth2.googleapis.com/token", iat: 1_800_000_000, exp: 1_800_003_600 });
    expect(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(createPublicKey(publicKey), Buffer.from(s, "base64url"))).toBe(true);
  });

  it("exchanges it for a token, caches it, and refreshes before it expires; concurrent callers share one request", async () => {
    let calls = 0;
    let t = 1_000_000;
    const fetchFn = (async (_u: string, init: RequestInit) => {
      calls++;
      const params = new URLSearchParams(String(init.body));
      expect(params.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      expect(params.get("assertion")!.split(".")).toHaveLength(3);
      return new Response(JSON.stringify({ access_token: `tok-${calls}`, expires_in: 3600 }));
    }) as unknown as typeof fetch;
    const auth = createGcpAuth(sa, { fetch: fetchFn, now: () => t });
    expect(await Promise.all([auth.getToken(), auth.getToken(), auth.getToken()])).toEqual(["tok-1", "tok-1", "tok-1"]);
    expect(calls).toBe(1);
    t += 3000 * 1000; // 50 minutes later: still valid
    expect(await auth.getToken()).toBe("tok-1");
    t += 600 * 1000; // inside the 2-minute safety margin
    expect(await auth.getToken()).toBe("tok-2");
  });

  it("explains a failed sign-in", async () => {
    const auth = createGcpAuth(sa, { fetch: (async () => new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid JWT Signature." }), { status: 400 })) as unknown as typeof fetch });
    await expect(auth.getToken()).rejects.toThrow(/Google sign-in failed \(HTTP 400\): Invalid JWT Signature/);
  });

  it("reads the key file as JSON or as base64", () => {
    const json = JSON.stringify({ ...sa, project_id: "my-proj", type: "service_account" });
    expect(parseServiceAccount(json).client_email).toBe(sa.client_email);
    expect(parseServiceAccount(Buffer.from(json).toString("base64")).project_id).toBe("my-proj");
    expect(() => parseServiceAccount("nonsense")).toThrow(/neither JSON nor base64/);
    expect(() => parseServiceAccount("{}")).toThrow(/no client_email/);
  });
});

describe("choosing the sandbox from the environment", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const gcp = { VERIFY_SANDBOX: "cloudrun", GCP_PROJECT: "p", CLOUD_RUN_JOB: "j", VERIFY_BUCKET: "b", GCP_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "a@b.c", private_key: privateKey }) };

  it("development without a setting: verification is off, quietly", () => {
    expect(sandboxFromEnv({})).toMatchObject({ mode: "off", sandbox: null, problems: [] });
  });
  it("PRODUCTION without a setting is a configuration problem: paid builds must not be delivered unverified by accident", () => {
    const r = sandboxFromEnv({ NODE_ENV: "production" });
    expect(r.problems[0]).toMatch(/WITHOUT being compiled or run/);
    expect(sandboxFromEnv({ NODE_ENV: "production", VERIFY_SANDBOX: "off" }).problems).toHaveLength(1);
    expect(sandboxFromEnv({ NODE_ENV: "production", VERIFY_SANDBOX: "off", ALLOW_UNVERIFIED_BUILDS: "1" }).problems).toEqual([]);
  });
  it("cloudrun needs its settings and defaults to Mumbai", () => {
    expect(sandboxFromEnv({ VERIFY_SANDBOX: "cloudrun" }).problems).toHaveLength(4);
    const ok = sandboxFromEnv(gcp);
    expect(ok.problems).toEqual([]);
    expect(ok.sandbox?.name).toBe("cloudrun:asia-south1");
    expect(sandboxFromEnv({ ...gcp, GCP_REGION: "europe-west1" }).sandbox?.name).toBe("cloudrun:europe-west1");
    expect(sandboxFromEnv({ ...gcp, GCP_SERVICE_ACCOUNT_JSON: "garbage" }).problems[0]).toMatch(/neither JSON/);
  });
  it("local needs the runner file; unknown values are rejected", () => {
    expect(sandboxFromEnv({ VERIFY_SANDBOX: "local" }).sandbox?.name).toBe("local");
    expect(sandboxFromEnv({ VERIFY_SANDBOX: "local", VERIFY_RUNNER_PATH: "/nope.mjs" }).problems[0]).toMatch(/not found/);
    expect(sandboxFromEnv({ VERIFY_SANDBOX: "magic" }).problems[0]).toMatch(/not valid/);
  });
});
