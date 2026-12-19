// Tests that ship INSIDE every exported project: the same user-journey and logged-in-attack checks the build sandbox ran, so the
// owner can re-run them against their own site (after a change, before going live, after deploying to staging).
//   npm run dev           then      npm run test:journeys
import type { GenFile } from "@/lib/files";
import { JOURNEYS_SOURCE } from "@/lib/journeys-source";

export const PROJECT_TEST_PATHS = ["tests/journeys.mjs", "tests/run-journeys.mjs", "TESTING.md"] as const;

const RUNNER = `// Checks your RUNNING site the way real users and attackers would: register, log in, log out, reset a password, admin login,
// profile, site content, products, checkout, and attacks such as opening another customer's order or changing a price.
// It is the same check Build_Core ran before delivering this project (see TESTING.md).
//
//   npm run dev                       (in another terminal)
//   npm run test:journeys             BASE_URL defaults to http://localhost:3000
//
// Reads .env: ADMIN_EMAIL and ADMIN_PASSWORD (the admin account from "npm run db:seed"), and DATABASE_URL (optional: with the
// psql command installed it also adds a test product and checks the password-reset link).
// It CREATES test data (accounts journey-*@example.com, a test product, orders). Use a development or staging database.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { journeyVerdict, runJourneys } from "./journeys.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\\/([A-Za-z]:)/, "$1")), "..");
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\\r?\\n/)) {
    const m = /^\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*(.*)\\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\\1$/, "$2");
  }
}
loadEnv(path.join(root, ".env"));

const base = (process.env.BASE_URL || "http://localhost:3000").replace(/\\/+$/, "");
const local = /^https?:\\/\\/(localhost|127\\.0\\.0\\.1|\\[::1\\])(:\\d+)?$/.test(base);
if (!local && !process.argv.includes("--yes")) {
  console.error(\`BASE_URL is \${base}, which is not this computer. This check creates test accounts, a product and orders there.\\nRun it against staging, not a live shop with real customers. To go ahead anyway: npm run test:journeys -- --yes\`);
  process.exit(2);
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/route\\.(ts|js)$/.test(e.name)) out.push(full);
  }
  return out;
}
const rel = (p) => path.relative(root, p).split(path.sep).join("/");
const files = walk(path.join(root, "app", "api")).map((p) => ({ path: rel(p), content: fs.readFileSync(p, "utf8") }));
for (const f of ["SRS.md", "prisma/schema.prisma"]) if (fs.existsSync(path.join(root, f))) files.push({ path: f, content: fs.readFileSync(path.join(root, f), "utf8") });

let sql = null;
const dbUrl = process.env.DATABASE_URL;
if (dbUrl && spawnSync("psql", ["--version"], { encoding: "utf8" }).status === 0) {
  const target = dbUrl.replace(/\\?.*$/, "");
  sql = async (query) => {
    const r = spawnSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", target, "-c", \`WITH t AS (\${query}) SELECT coalesce(json_agg(t), '[]'::json) FROM t\`], { encoding: "utf8", timeout: 30_000, env: { ...process.env, PGTZ: "UTC" } }); // Prisma stores times in UTC
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || "psql failed").slice(-600));
    return JSON.parse(r.stdout.trim().split(/\\r?\\n/).filter(Boolean).pop() || "[]");
  };
} else console.log("(No psql or DATABASE_URL: the checks that need direct database access, the test product and the reset link, will be skipped.)");

const admin = process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD ? { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } : null;
if (!admin) console.log("(ADMIN_EMAIL / ADMIN_PASSWORD are not set: the admin checks will be skipped.)");

try {
  if (!(await fetch(base, { redirect: "manual" }).catch(() => null))) {
    console.error(\`Nothing answers at \${base}. Start the site first (npm run dev, or npm run build && npm start).\`);
    process.exit(2);
  }
} catch {}

const { journeys, attacks } = await runJourneys({ base, files, admin, sql });
const all = [...journeys, ...attacks];
const mark = { pass: "PASS", fail: "FAIL", skip: "skip" };
for (const c of all) console.log(\`\${mark[c.status]}  \${c.severity.padEnd(8)} \${c.title}\${c.status !== "pass" && c.evidence ? "\\n      " + c.evidence : ""}\`);
const v = journeyVerdict(all);
console.log(\`\\n\${v.passed} passed, \${v.failing.length} failed (must fix), \${v.warnings.length} warning(s), \${v.skipped} skipped.\`);
process.exit(v.failing.length ? 1 : 0);
`;

const TESTING_MD = `# Testing this site

Before this project was delivered, Build_Core built it, ran it with a real database and checked it like real users and attackers would.
The same checks ship with the project, so you can run them again whenever you change something.

## Run the checks

1. Start the site: \`npm run dev\` (or \`npm run build && npm start\`)
2. In another terminal: \`npm run test:journeys\`

It reads \`.env\`: \`ADMIN_EMAIL\` and \`ADMIN_PASSWORD\` (the admin account) and, optionally, \`DATABASE_URL\`. With the \`psql\` command installed
it also adds a test product and tests the password-reset link. The command ends with exit code 1 when a must-fix check fails, so it can run in CI.

**It creates test data** (accounts \`journey-*@example.com\`, a test product, orders). Use a development or staging database, never a live
shop with real customers. For a site that is not on this computer: \`BASE_URL=https://staging.example.com npm run test:journeys -- --yes\`.

## What is checked

- **Accounts:** register, duplicate and weak passwords, "who am I", log out (really signed out), log in, wrong password, forgot and reset password (link works once, expires)
- **Admin:** admin login, normal users cannot use admin pages or APIs, site content editing, product create / edit / delete
- **Shop** (when the site sells things): catalogue, product page, checkout with prices computed by the server, order history
- **Attacks:** opening another customer's order, changing the price or total in the request, negative quantities, buying more than the stock, making yourself admin through the profile or registration form

Each line says PASS, FAIL (with the request that failed and what to change) or skip (with the reason).
`;

/** The test files every exported project contains. */
export function projectTestFiles(): GenFile[] {
  return [
    { path: "tests/journeys.mjs", content: JOURNEYS_SOURCE },
    { path: "tests/run-journeys.mjs", content: RUNNER },
    { path: "TESTING.md", content: TESTING_MD },
  ];
}
