// Hosting the studio on Google Cloud Run: the visitor's real address behind Google's load balancer (a faked X-Forwarded-For must
// not dodge a rate limit), the container and Cloud Build files (no keys inside, the right timeouts), and the setup script
// (scripts/gcp-studio.mjs): which settings become secrets, that no key value is ever on a command line, and the load balancer it
// builds. No network, no gcloud: the script's steps are checked as data.
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clientIpFrom, trustedHops } from "@/lib/client-ip";
import { clientIpOf } from "@/lib/rate-limit";
import { FAKE } from "./fixtures/fake-secrets";
import * as gcpModule from "../scripts/gcp-studio.mjs";

type Step = { label: string; args: string[]; input?: string };
type Opts = { project: string; domain: string; region: string };
/** scripts/gcp-studio.mjs is plain JavaScript: its exports, typed for these tests */
const gcp = gcpModule as unknown as {
  parseEnv(text: string): Record<string, string>;
  splitEnv(env: Record<string, string>, domain: string): { secrets: Record<string, string>; plain: Record<string, string>; skipped: string[] };
  setupSteps(o: Opts, env: Record<string, string>): Step[];
  describe(s: Step): string;
  urlMapYaml(o: Opts): string;
  redirectYaml(): string;
  parseArgs(argv: string[]): Record<string, unknown>;
  checkOptions(o: Opts): void;
  buildSubstitutions(o: Opts, env: Record<string, string>): string;
};

// the rate-limit module talks to the database; these tests only use its address helper
vi.mock("@/lib/db", () => ({ db: {} }));

const h = (xff?: string, extra: Record<string, string> = {}) => new Headers({ ...(xff ? { "x-forwarded-for": xff } : {}), ...extra });
afterEach(() => vi.unstubAllEnvs());

describe("the visitor's address", () => {
  it("Vercel and your own computer: the first entry (Vercel overwrites the header)", () => {
    expect(clientIpFrom(h("1.1.1.1, 10.0.0.1"), {})).toBe("1.1.1.1");
    expect(clientIpFrom(h(undefined, { "x-real-ip": "2.2.2.2" }), {})).toBe("2.2.2.2");
    expect(clientIpFrom(h(), {})).toBe("unknown");
    expect(trustedHops({ VERCEL: "1" })).toBeNull();
  });
  it("Cloud Run: the entry Google added, never one the visitor wrote", () => {
    const run = { K_SERVICE: "build-core-studio" };
    expect(clientIpFrom(h("6.6.6.6, 203.0.113.9"), run)).toBe("203.0.113.9"); // the visitor sent 6.6.6.6 themselves
    const lb = { K_SERVICE: "build-core-studio", CLIENT_IP_HOPS: "1" };
    expect(clientIpFrom(h("6.6.6.6, 7.7.7.7, 203.0.113.9, 34.120.0.1"), lb)).toBe("203.0.113.9"); // ..., visitor, load balancer
    expect(clientIpFrom(h("203.0.113.9"), lb)).toBe("203.0.113.9"); // fewer entries than expected: the only one there
    expect(clientIpFrom(h("hello, <script>, 34.120.0.1"), lb)).toBe("unknown"); // never falls back to a visitor-written value
    expect(clientIpFrom(h(undefined, { "x-real-ip": "2.2.2.2" }), run)).toBe("unknown"); // Google never sets x-real-ip: a visitor did
    expect(clientIpFrom(h("[2001:db8::1]:443, 34.120.0.1"), lb)).toBe("2001:db8::1");
    expect(clientIpFrom(h("198.51.100.4:51234, 34.120.0.1"), lb)).toBe("198.51.100.4");
    expect(trustedHops({ CLIENT_IP_HOPS: "abc", K_SERVICE: "s" })).toBe(0);
  });
  it("the shared rate limits use it", () => {
    vi.stubEnv("K_SERVICE", "build-core-studio");
    vi.stubEnv("CLIENT_IP_HOPS", "1");
    expect(clientIpOf(h("1.2.3.4, 203.0.113.9, 34.120.0.1"))).toBe("203.0.113.9");
  });
  it("the proxy's per-minute limit cannot be dodged by faking a new first address on every request", async () => {
    vi.stubEnv("K_SERVICE", "build-core-studio");
    vi.stubEnv("CLIENT_IP_HOPS", "1");
    const { proxy } = await import("@/proxy");
    const call = (xff: string) => proxy(new NextRequest("https://buildcore.com/api/nothing", { headers: { "user-agent": "Mozilla/5.0 Chrome/131", "sec-fetch-site": "same-origin", "accept-language": "en-IN", "x-forwarded-for": xff } })).status;
    const faker = Array.from({ length: 125 }, (_, i) => call(`10.1.${i % 250}.${i}, 203.0.113.77, 34.120.0.1`));
    expect(faker.filter((s) => s === 429)).toHaveLength(5); // 120 a minute, then refused
    const visitors = Array.from({ length: 125 }, (_, i) => call(`10.9.9.9, 198.18.7.${i}, 34.120.0.1`));
    expect(visitors.filter((s) => s === 429)).toHaveLength(0); // 125 real people behind the same faked first entry are not one
  });
});

describe("the container and Cloud Build", () => {
  const docker = fs.readFileSync("Dockerfile", "utf8");
  const build = fs.readFileSync("cloudbuild.yaml", "utf8");
  it("no keys go into the image or the upload; it runs as an unprivileged user", () => {
    for (const ignore of [".dockerignore", ".gcloudignore"]) {
      const lines = fs.readFileSync(ignore, "utf8").split("\n").map((l) => l.trim());
      for (const must of [".env", ".env.*", "*.pem"]) expect(lines, `${ignore} ${must}`).toContain(must);
    }
    expect(docker).not.toMatch(/^\s*(COPY|ADD)\s+[^\n]*\.env/m);
    expect(docker).not.toMatch(/^\s*(ARG|ENV)\s+[^\n]*(SECRET|KEY|TOKEN|PASSWORD|DATABASE_URL)/im);
    expect(docker).toMatch(/^USER node$/m);
    expect(docker).toMatch(/^CMD \["node", "server\.js"\]$/m);
    expect(docker).toContain("NEXT_OUTPUT=standalone npx next build");
    expect(docker).toContain("node_modules/.prisma"); // the Prisma engine of this Linux
  });
  it("Cloud Build rolls out with the settings the studio needs and never touches its keys", () => {
    for (const flag of ["--timeout=3600", "--min-instances=1", "--ingress=internal-and-cloud-load-balancing", "--allow-unauthenticated", "--update-env-vars=CLIENT_IP_HOPS=1", "--service-account=${_RUNTIME_SA}"]) expect(build, flag).toContain(flag);
    expect(build).not.toMatch(/--(set|update|clear|remove)-secrets|--set-env-vars|--clear-env-vars/); // would replace the keys on the service
    expect(build).toContain("_REGION: asia-southeast1");
    expect(build).toContain("logging: CLOUD_LOGGING_ONLY"); // required with a custom build account
  });
  it("next.config: the standalone server only for the image, the slow WebAssembly compiler only on Windows", () => {
    const cfg = fs.readFileSync("next.config.ts", "utf8");
    expect(cfg).toContain("process.env.NEXT_OUTPUT === 'standalone'");
    expect(cfg).toContain("process.platform !== 'win32'");
    expect(cfg).toMatch(/outputFileTracingExcludes[\s\S]*'tests\/\*\*'[\s\S]*'\.env\*'/);
  });
});

describe("scripts/gcp-studio.mjs", () => {
  const env = () =>
    gcp.parseEnv(
      [
        "# my settings",
        `DATABASE_URL="${FAKE.databaseUrl()}"`,
        `STRIPE_SECRET_KEY=${FAKE.stripeLive()}`,
        `RAZORPAY_KEY_SECRET='${FAKE.webhookSecret()}'`,
        `export GEMINI_API_KEY=${FAKE.googleApiKey()}   # main model`,
        "VERCEL_TOKEN=tok_for_domains_api",
        "VERCEL_URL=build-core-sigma.vercel.app",
        "NEXTAUTH_URL=http://localhost:3000",
        "NEXT_PUBLIC_APP_URL=http://localhost:3000",
        "NEXT_PUBLIC_SITE_NAME=Build_Core",
        "PORT=3000",
        "EMPTY=",
      ].join("\r\n"),
    );
  const o = { project: "build-core-482211", domain: "buildcore.com", region: "asia-southeast1" };

  it("reads .env like dotenv: quotes, export, comments, Windows line ends; empty values are left out", () => {
    const e = env();
    expect(e.DATABASE_URL).toBe(FAKE.databaseUrl());
    expect(e.RAZORPAY_KEY_SECRET).toBe(FAKE.webhookSecret());
    expect(e.GEMINI_API_KEY).toBe(FAKE.googleApiKey());
    expect("EMPTY" in e).toBe(false);
  });
  it("keys become secrets; the studio's own address becomes the domain; host settings are left out", () => {
    const { secrets, plain, skipped } = gcp.splitEnv(env(), "buildcore.com");
    expect(Object.keys(secrets).sort()).toEqual(["DATABASE_URL", "GEMINI_API_KEY", "RAZORPAY_KEY_SECRET", "STRIPE_SECRET_KEY", "VERCEL_TOKEN"]);
    expect(plain).toEqual({ NEXTAUTH_URL: "https://buildcore.com", NEXT_PUBLIC_APP_URL: "https://buildcore.com", NEXT_PUBLIC_SITE_NAME: "Build_Core" });
    expect(skipped.sort()).toEqual(["PORT", "VERCEL_URL"]);
  });
  it("no key value is ever on a command line or printed; each goes through standard input", () => {
    const steps = gcp.setupSteps(o, env());
    const values = [FAKE.databaseUrl(), FAKE.stripeLive(), FAKE.webhookSecret(), FAKE.googleApiKey(), "tok_for_domains_api"];
    for (const s of steps) {
      for (const v of values) {
        expect(s.args.join(" "), s.label).not.toContain(v);
        expect(gcp.describe(s)).not.toContain(v);
      }
    }
    const secretSteps = steps.filter((s) => s.args[0] === "secrets");
    expect(secretSteps).toHaveLength(5);
    for (const s of secretSteps) {
      expect(s.args).toContain("-"); // --data-file -
      expect(values).toContain(s.input ?? "");
      expect(gcp.describe(s)).toContain("<hidden>");
    }
    const grant = steps.find((s) => s.args.includes("--update-secrets"))!;
    expect(grant.args.at(-1)).toBe("DATABASE_URL=studio_DATABASE_URL:latest,STRIPE_SECRET_KEY=studio_STRIPE_SECRET_KEY:latest,RAZORPAY_KEY_SECRET=studio_RAZORPAY_KEY_SECRET:latest,GEMINI_API_KEY=studio_GEMINI_API_KEY:latest,VERCEL_TOKEN=studio_VERCEL_TOKEN:latest");
  });
  it("builds in the right order: accounts, image and service, keys, then the load balancer for the domain", () => {
    const steps = gcp.setupSteps(o, env());
    const at = (pred: (s: Step) => boolean) => steps.findIndex(pred);
    const build = at((s) => s.args[0] === "builds");
    const keys = at((s) => s.args.includes("--update-secrets"));
    const neg = at((s) => s.args[1] === "network-endpoint-groups");
    const builderRole = at((s) => s.args.includes("roles/run.admin"));
    expect(builderRole).toBeLessThan(build);
    expect(build).toBeLessThan(keys);
    expect(keys).toBeLessThan(neg); // the service exists before the load balancer points at it
    const cert = steps.find((s) => s.args[1] === "ssl-certificates")!;
    expect(cert.args).toContain("buildcore.com,www.buildcore.com");
    const rules = steps.filter((s) => s.args[1] === "forwarding-rules").map((s) => s.args.at(s.args.indexOf("--ports") + 1));
    expect(rules).toEqual(["443", "80"]);
    expect(gcp.urlMapYaml(o)).toMatch(/hosts:\n  - www\.buildcore\.com[\s\S]*hostRedirect: buildcore\.com\n    httpsRedirect: true/);
    expect(gcp.redirectYaml()).toContain("httpsRedirect: true");
    expect(steps.find((s) => s.args.includes("--custom-request-header"))!.args).toContain("X-Client-City:{client_city}");
  });
  it("options are checked, and the domain is cleaned up", () => {
    expect(gcp.parseArgs(["setup", "--project", "build-core-482211", "--domain", "https://BuildCore.com/", "--dry-run"])).toMatchObject({ cmd: "setup", domain: "buildcore.com", dry: true, region: "asia-southeast1" });
    expect(() => gcp.checkOptions({ ...o, domain: "buildcore.com; rm -rf /" })).toThrow(/--domain/);
    expect(() => gcp.checkOptions({ ...o, project: "Bad Project" })).toThrow(/--project/);
    expect(() => gcp.parseArgs(["setup", "--force"])).toThrow(/Unknown option/);
    expect(() => gcp.buildSubstitutions(o, { NEXT_PUBLIC_SITE_NAME: "Build, Core" })).toThrow(/comma/);
    expect(gcp.buildSubstitutions(o, {})).toBe("_REGION=asia-southeast1,_SERVICE=build-core-studio,_REPO=build-core,_APP_URL=https://buildcore.com,_SITE_NAME=,_CONTACT_EMAIL=,_RUNTIME_SA=build-core-studio@build-core-482211.iam.gserviceaccount.com");
  });
});
