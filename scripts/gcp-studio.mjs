// Puts the studio on Google Cloud Run behind Google's load balancer, at your own domain. Run it on your computer, where gcloud is
// signed in (gcloud auth login) and your .env holds the real keys. README: "Hosting the studio on Google Cloud Run".
//
//   node scripts/gcp-studio.mjs setup   --project <id> --domain buildcore.com   everything, once (safe to run again)
//   node scripts/gcp-studio.mjs secrets --project <id> --domain buildcore.com   after you change or rotate a key in .env
//   node scripts/gcp-studio.mjs deploy  --project <id> --domain buildcore.com   build and roll out the current code by hand
//   node scripts/gcp-studio.mjs trigger --project <id> --domain buildcore.com   roll out on every push to main (GitHub)
//   node scripts/gcp-studio.mjs status  --project <id> --domain buildcore.com   address, certificate, DNS and a live check
// Options: --region (default asia-southeast1, Singapore), --env (default .env), --repo owner/name (default sunanya2907/codev-studio),
// --dry-run (prints every command, runs nothing).
//
// Keys go into Secret Manager through standard input, never on a command line, and nothing here prints a key's value.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const NAMES = {
  service: "build-core-studio",
  repo: "build-core",
  runtimeSa: "build-core-studio",
  builderSa: "build-core-builder",
  ip: "build-core-ip",
  neg: "build-core-neg",
  backend: "build-core-backend",
  urlMap: "build-core-map",
  redirectMap: "build-core-http-redirect",
  cert: "build-core-cert",
  httpsProxy: "build-core-https",
  httpProxy: "build-core-http",
  httpsRule: "build-core-https-rule",
  httpRule: "build-core-http-rule",
};

/** Settings that are about the machine or the host, not keys: never copied from .env to Cloud Run. */
const NOT_COPIED = /^(PORT|HOSTNAME|NODE_ENV|K_SERVICE|K_REVISION|K_CONFIGURATION|CLIENT_IP_HOPS|VERCEL|VERCEL_.*_URL|VERCEL_URL|VERCEL_ENV|VERCEL_REGION|NEXT_OUTPUT|PRISMA_.*_(BINARY|LIBRARY)|PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING)$/;
/** Addresses of the studio itself: on Google they are the domain, whatever your .env (made for your computer) says. */
const SITE_URL_KEYS = /^(NEXT_PUBLIC_APP_URL|AUTH_URL|NEXTAUTH_URL|APP_URL|SITE_URL)$/;

/** KEY=value lines of a .env file (quotes removed, comments and empty values skipped). */
export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    if (v !== "") out[m[1]] = v;
  }
  return out;
}

/** What goes where: keys to Secret Manager, public values as plain settings, host settings left out. */
export function splitEnv(env, domain) {
  const secrets = {};
  const plain = {};
  const skipped = [];
  for (const [k, v] of Object.entries(env)) {
    if (NOT_COPIED.test(k)) skipped.push(k);
    else if (SITE_URL_KEYS.test(k)) plain[k] = `https://${domain}`;
    else if (k.startsWith("NEXT_PUBLIC_")) plain[k] = v;
    else secrets[k] = v;
  }
  plain.NEXT_PUBLIC_APP_URL = `https://${domain}`;
  return { secrets, plain, skipped };
}

export const secretId = (key) => `studio_${key}`;

export function checkOptions(o) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(o.project ?? "")) throw new Error("--project must be your Google Cloud project id (for example build-core-123456).");
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(o.domain ?? "")) throw new Error("--domain must be a domain like buildcore.com (no https://, no path).");
  if (!/^[a-z]+-[a-z]+\d$/.test(o.region)) throw new Error("--region must be a Google Cloud region like asia-southeast1.");
}

const sa = (name, project) => `${name}@${project}.iam.gserviceaccount.com`;

/** A step: the gcloud arguments, optional standard input (a key's value: shown as <hidden>), and whether "already exists" is fine. */
const step = (label, args, extra = {}) => ({ label, args, ...extra });

export function buildSubstitutions(o, env) {
  const subs = {
    _REGION: o.region,
    _SERVICE: NAMES.service,
    _REPO: NAMES.repo,
    _APP_URL: `https://${o.domain}`,
    _SITE_NAME: env.NEXT_PUBLIC_SITE_NAME ?? "",
    _CONTACT_EMAIL: env.NEXT_PUBLIC_CONTACT_EMAIL ?? "",
    _RUNTIME_SA: sa(NAMES.runtimeSa, o.project),
  };
  // gcloud splits --substitutions at commas: a value with a comma would break it
  for (const [k, v] of Object.entries(subs)) if (/[,\n]/.test(v)) throw new Error(`${k} may not contain a comma or a line break.`);
  return Object.entries(subs).map(([k, v]) => `${k}=${v}`).join(",");
}

export function deploySteps(o, env) {
  return [
    step("Build the image and roll it out (Cloud Build, about 6-10 minutes)", [
      "builds", "submit", "--project", o.project, "--region", o.region, "--config", "cloudbuild.yaml",
      "--service-account", `projects/${o.project}/serviceAccounts/${sa(NAMES.builderSa, o.project)}`,
      "--substitutions", buildSubstitutions(o, env), ".",
    ]),
  ];
}

export function secretSteps(o, env) {
  const { secrets, plain } = splitEnv(env, o.domain);
  const steps = [];
  for (const [k, v] of Object.entries(secrets)) {
    steps.push(step(`Key ${k} -> Secret Manager`, ["secrets", "create", secretId(k), "--project", o.project, "--replication-policy", "automatic", "--data-file", "-"], { input: v, okIfExists: true, then: ["secrets", "versions", "add", secretId(k), "--project", o.project, "--data-file", "-"] }));
  }
  const keys = Object.keys(secrets);
  if (keys.length) {
    steps.push(step("Give the running studio its keys (the newest version of each)", ["run", "services", "update", NAMES.service, "--project", o.project, "--region", o.region, "--update-secrets", keys.map((k) => `${k}=${secretId(k)}:latest`).join(",")]));
  }
  const plainList = Object.entries(plain);
  if (plainList.some(([, v]) => /[,]/.test(v))) throw new Error("A NEXT_PUBLIC_ value contains a comma; set it by hand in the Cloud Run console.");
  steps.push(step("Public settings and the studio's address", ["run", "services", "update", NAMES.service, "--project", o.project, "--region", o.region, "--update-env-vars", plainList.map(([k, v]) => `${k}=${v}`).join(",")]));
  return steps;
}

export function setupSteps(o, env) {
  const P = ["--project", o.project];
  const runtime = sa(NAMES.runtimeSa, o.project);
  const builder = sa(NAMES.builderSa, o.project);
  const role = (member, r) => step(`Role ${r} for ${member.split("@")[0]}`, ["projects", "add-iam-policy-binding", o.project, "--member", `serviceAccount:${member}`, "--role", r, "--condition", "None", "--quiet"]);
  const tmp = path.join(os.tmpdir(), "build-core-gcp");
  return [
    step("Turn on the Google Cloud services the studio uses", ["services", "enable", "run.googleapis.com", "artifactregistry.googleapis.com", "cloudbuild.googleapis.com", "secretmanager.googleapis.com", "compute.googleapis.com", ...P]),
    step("Container registry for the studio's images", ["artifacts", "repositories", "create", NAMES.repo, "--repository-format", "docker", "--location", o.region, ...P], { okIfExists: true }),
    step("Account the studio runs as", ["iam", "service-accounts", "create", NAMES.runtimeSa, "--display-name", "Build_Core studio (Cloud Run)", ...P], { okIfExists: true }),
    role(runtime, "roles/secretmanager.secretAccessor"),
    step("Account Cloud Build builds and deploys with", ["iam", "service-accounts", "create", NAMES.builderSa, "--display-name", "Build_Core studio builder (Cloud Build)", ...P], { okIfExists: true }),
    role(builder, "roles/run.admin"),
    role(builder, "roles/artifactregistry.writer"),
    role(builder, "roles/logging.logWriter"),
    role(builder, "roles/storage.objectViewer"),
    step("Let the builder start the studio as its account", ["iam", "service-accounts", "add-iam-policy-binding", runtime, "--member", `serviceAccount:${builder}`, "--role", "roles/iam.serviceAccountUser", ...P, "--quiet"]),
    ...deploySteps(o, env),
    ...secretSteps(o, env),
    // ---- the load balancer at your domain
    step("A fixed internet address for your domain", ["compute", "addresses", "create", NAMES.ip, "--global", "--ip-version", "IPV4", ...P], { okIfExists: true }),
    step("Connect the load balancer to the Cloud Run service", ["compute", "network-endpoint-groups", "create", NAMES.neg, "--region", o.region, "--network-endpoint-type", "serverless", "--cloud-run-service", NAMES.service, ...P], { okIfExists: true }),
    step("Load balancer backend", ["compute", "backend-services", "create", NAMES.backend, "--global", "--load-balancing-scheme", "EXTERNAL_MANAGED", ...P], { okIfExists: true }),
    step("Add the service to the backend", ["compute", "backend-services", "add-backend", NAMES.backend, "--global", "--network-endpoint-group", NAMES.neg, "--network-endpoint-group-region", o.region, ...P], { okIfExists: true }),
    step("Send the visitor's country and city to the studio (admin activity page)", ["compute", "backend-services", "update", NAMES.backend, "--global", "--custom-request-header", "X-Client-Region:{client_region}", "--custom-request-header", "X-Client-Region-Subdivision:{client_region_subdivision}", "--custom-request-header", "X-Client-City:{client_city}", ...P]),
    step(`HTTPS routing (www.${o.domain} moves to ${o.domain})`, ["compute", "url-maps", "import", NAMES.urlMap, "--global", "--source", path.join(tmp, "url-map.yaml"), "--quiet", ...P], { file: { path: path.join(tmp, "url-map.yaml"), content: urlMapYaml(o) } }),
    step(`Google-managed certificate for ${o.domain} and www.${o.domain}`, ["compute", "ssl-certificates", "create", NAMES.cert, "--domains", `${o.domain},www.${o.domain}`, "--global", ...P], { okIfExists: true }),
    step("HTTPS proxy", ["compute", "target-https-proxies", "create", NAMES.httpsProxy, "--url-map", NAMES.urlMap, "--ssl-certificates", NAMES.cert, "--global", ...P], { okIfExists: true }),
    step("Port 443 on the fixed address", ["compute", "forwarding-rules", "create", NAMES.httpsRule, "--load-balancing-scheme", "EXTERNAL_MANAGED", "--network-tier", "PREMIUM", "--address", NAMES.ip, "--target-https-proxy", NAMES.httpsProxy, "--global", "--ports", "443", ...P], { okIfExists: true }),
    step("http:// moves to https://", ["compute", "url-maps", "import", NAMES.redirectMap, "--global", "--source", path.join(tmp, "redirect.yaml"), "--quiet", ...P], { file: { path: path.join(tmp, "redirect.yaml"), content: redirectYaml() } }),
    step("HTTP proxy for the redirect", ["compute", "target-http-proxies", "create", NAMES.httpProxy, "--url-map", NAMES.redirectMap, "--global", ...P], { okIfExists: true }),
    step("Port 80 on the fixed address", ["compute", "forwarding-rules", "create", NAMES.httpRule, "--load-balancing-scheme", "EXTERNAL_MANAGED", "--network-tier", "PREMIUM", "--address", NAMES.ip, "--target-http-proxy", NAMES.httpProxy, "--global", "--ports", "80", ...P], { okIfExists: true }),
  ];
}

export function triggerSteps(o, env) {
  const [owner, name] = (o.repoSlug ?? "sunanya2907/codev-studio").split("/");
  return [
    step("Roll out on every push to main (needs the Cloud Build GitHub app connected to the repository first)", [
      "builds", "triggers", "create", "github", "--name", "build-core-studio-main", "--project", o.project, "--region", o.region,
      "--repo-owner", owner, "--repo-name", name, "--branch-pattern", "^main$", "--build-config", "cloudbuild.yaml",
      "--service-account", `projects/${o.project}/serviceAccounts/${sa(NAMES.builderSa, o.project)}`, "--substitutions", buildSubstitutions(o, env),
    ], { okIfExists: true }),
  ];
}

export function urlMapYaml(o) {
  return `name: ${NAMES.urlMap}
defaultService: projects/${o.project}/global/backendServices/${NAMES.backend}
hostRules:
- hosts:
  - www.${o.domain}
  pathMatcher: to-apex
pathMatchers:
- name: to-apex
  defaultUrlRedirect:
    hostRedirect: ${o.domain}
    httpsRedirect: true
    redirectResponseCode: MOVED_PERMANENTLY_DEFAULT
    stripQuery: false
`;
}

export function redirectYaml() {
  return `name: ${NAMES.redirectMap}
defaultUrlRedirect:
  httpsRedirect: true
  redirectResponseCode: MOVED_PERMANENTLY_DEFAULT
  stripQuery: false
`;
}

/** How a step is shown: the command, with <hidden> instead of any key value. */
export function describe(s) {
  return `gcloud ${s.args.map((a) => (/[\s{}]/.test(a) ? `"${a}"` : a)).join(" ")}${s.input !== undefined ? "   (value from .env: <hidden>)" : ""}`;
}

// ---------------------------------------------------------------------------------------------------------------- running
const quoteForCmd = (a) => (/[\s&|<>^"(){},;=]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
function gcloud(args, input) {
  const win = process.platform === "win32";
  // gcloud is gcloud.cmd on Windows, which Node starts only through the shell: quote every argument for cmd.exe
  const r = win ? spawnSync("gcloud", args.map(quoteForCmd), { shell: true, input, encoding: "utf8" }) : spawnSync("gcloud", args, { input, encoding: "utf8" });
  if (r.error) throw new Error(`Could not start gcloud (${r.error.message}). Install the Google Cloud CLI and run: gcloud auth login`);
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function run(steps, dry) {
  for (const [i, s] of steps.entries()) {
    console.log(`\n[${i + 1}/${steps.length}] ${s.label}\n  ${describe(s)}`);
    if (dry) continue;
    if (s.file) {
      fs.mkdirSync(path.dirname(s.file.path), { recursive: true });
      fs.writeFileSync(s.file.path, s.file.content);
    }
    const r = gcloud(s.args, s.input);
    if (r.ok) continue;
    if (s.okIfExists && /already exists|ALREADY_EXISTS|already in use/i.test(r.out)) {
      if (s.then) {
        const again = gcloud(s.then, s.input);
        if (!again.ok) throw new Error(`Step failed: ${s.label}\n${again.out.trim().slice(-1500)}`);
        console.log("  (existed: added a new version)");
      } else console.log("  (already there)");
      continue;
    }
    throw new Error(`Step failed: ${s.label}\n${r.out.trim().slice(-1500)}\nFix it and run the same command again: finished steps are skipped.`);
  }
}

function status(o) {
  const P = ["--project", o.project];
  const ip = gcloud(["compute", "addresses", "describe", NAMES.ip, "--global", "--format", "value(address)", ...P]);
  const cert = gcloud(["compute", "ssl-certificates", "describe", NAMES.cert, "--global", "--format", "value(managed.status,managed.domainStatus)", ...P]);
  console.log(`Address: ${ip.ok ? ip.out.trim() : "not created yet"}`);
  console.log(`Certificate: ${cert.ok ? cert.out.trim() : "not created yet"} (ACTIVE about 15-60 minutes after the DNS records point at the address)`);
  if (ip.ok) {
    console.log(`\nDNS records at your domain registrar:\n  ${o.domain}       A  ${ip.out.trim()}\n  www.${o.domain}   A  ${ip.out.trim()}\n(remove the old records that point at Vercel)`);
  }
  return fetch(`https://${o.domain}/`, { redirect: "manual" })
    .then((r) => console.log(`\nhttps://${o.domain}/ answers ${r.status}${r.headers.get("strict-transport-security") ? " with security headers" : ""}`))
    .catch((e) => console.log(`\nhttps://${o.domain}/ does not answer yet (${e.cause?.code ?? e.message}): DNS or the certificate is not ready.`));
}

export function parseArgs(argv) {
  const o = { cmd: argv[0], region: "asia-southeast1", envFile: ".env", dry: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--project") o.project = next();
    else if (a === "--domain") o.domain = String(next() ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    else if (a === "--region") o.region = next();
    else if (a === "--env") o.envFile = next();
    else if (a === "--repo") o.repoSlug = next();
    else if (a === "--dry-run") o.dry = true;
    else throw new Error(`Unknown option ${a}`);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!["setup", "secrets", "deploy", "trigger", "status"].includes(o.cmd)) {
    console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(0, 12).join("\n"));
    process.exit(1);
  }
  checkOptions(o);
  if (o.cmd === "status") return status(o);
  if (!fs.existsSync(o.envFile)) throw new Error(`${o.envFile} not found: run this from the studio folder, where your .env is.`);
  const env = parseEnv(fs.readFileSync(o.envFile, "utf8"));
  if (!env.DATABASE_URL) throw new Error(`${o.envFile} has no DATABASE_URL.`);
  const { secrets, skipped } = splitEnv(env, o.domain);
  console.log(`${Object.keys(secrets).length} keys from ${o.envFile} go to Secret Manager${skipped.length ? `; not copied (host settings): ${skipped.join(", ")}` : ""}.`);
  const steps = o.cmd === "setup" ? setupSteps(o, env) : o.cmd === "secrets" ? secretSteps(o, env) : o.cmd === "deploy" ? deploySteps(o, env) : triggerSteps(o, env);
  run(steps, o.dry);
  if (o.cmd === "setup" && !o.dry) await status(o);
  console.log(o.dry ? "\nDry run: nothing was changed." : "\nDone.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(`\n${e.message}`);
    process.exit(1);
  });
}
