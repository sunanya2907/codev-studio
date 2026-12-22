// The test report and the security report of a build, from what the build check recorded (VerificationRecord + its evidence).
// Nothing here is estimated: every row is a check that ran, with its result and the evidence it found. What was NOT tested is
// listed too, because a report that only shows passes is not proof.
import type { VerificationRecord } from "@/lib/build/job-runner";
import type { SecurityProbe } from "@/lib/build/verify-types";
import type { GenFile } from "@/lib/files";
import type { Inventory } from "@/lib/docs/inventory";
import { cell, ms, result, table } from "@/lib/docs/md";
import { verdictLine } from "@/lib/docs/srs";

const STEP_MEANING: Record<string, string> = {
  install: "install the exact package versions",
  audit: "check the packages for known vulnerabilities",
  prisma: "generate the database client",
  "prisma-validate": "check the database schema",
  "prisma-generate": "generate the database client",
  "db-push": "create the database tables",
  seed: "create the admin account and demo data",
  typecheck: "TypeScript strict type check of every file",
  build: "production build (next build)",
  start: "start the site",
  smoke: "open every page and endpoint",
  journeys: "use the site like real users and attackers",
  browser: "click through the site in a real Chromium browser",
  security: "anonymous attack probes",
};

// The journey tester marks its logged-in attacks (another user's data, prices, becoming admin ...) with group "journey"; the runner
// lists them with the anonymous probes too. Sorted by that mark, never guessed from the wording.
const isAttack = (c: SecurityProbe) => c.group === "journey";
const key = (c: SecurityProbe) => `${c.id}|${c.route ?? ""}`;
function attacksOf(v: VerificationRecord | null): { anonymous: SecurityProbe[]; loggedIn: SecurityProbe[] } {
  const probes = v?.evidence?.probes ?? [];
  const loggedIn = new Map<string, SecurityProbe>();
  for (const c of [...probes, ...(v?.journeys?.checks ?? [])]) if (isAttack(c) && !loggedIn.has(key(c))) loggedIn.set(key(c), c);
  return { anonymous: probes.filter((p) => !isAttack(p)), loggedIn: [...loggedIn.values()] };
}

const checkRows = (list: SecurityProbe[]) => list.map((c) => [c.title, c.severity, c.route ?? "-", result(c.status), c.evidence ?? ""]);

function notTested(v: VerificationRecord | null): string[] {
  const out: string[] = [];
  if (!v || v.status === "skipped") return ["Nothing: this build was not verified."];
  if (v.degraded) out.push("The check ran without a database: sign-up, sign-in, orders and the logged-in attacks could not run.");
  if (!v.journeys?.tested) out.push("User journeys did not run.");
  if (!v.browser?.tested) out.push("The real-browser checks did not run (this sandbox had no browser, or there was no database).");
  else if (!v.browser.enforced) out.push("Browser checks were reported only: their failures did not block the build.");
  const skipped = [...(v.evidence?.probes ?? []), ...(v.journeys?.checks ?? []), ...(v.browser?.checks ?? [])].filter((c) => c.status === "skip");
  for (const c of skipped.slice(0, 15)) out.push(`${c.title}: could not be judged${c.evidence ? ` (${c.evidence})` : ""}.`);
  out.push("Payments, e-mail and uploads were tested against test modes and fakes, not real money or real inboxes.");
  out.push("Load, many users at once, and the host's own settings (domain, HTTPS, backups) are not part of this check.");
  out.push("Automatic tests show that the checked paths work; they cannot prove that there are no other bugs.");
  return out;
}

export function testReportMarkdown(o: { appName: string; buildId: string; verification: VerificationRecord | null; files: GenFile[] }): string {
  const v = o.verification;
  const e = v?.evidence;
  const j = v?.journeys;
  const b = v?.browser;
  const a = v?.audit;
  const journeyRows = (j?.checks ?? []).filter((c) => !isAttack(c));
  const attackCount = (j?.checks.length ?? 0) - journeyRows.length;
  const tests = o.files.filter((f) => /^(tests?|__tests__)\//.test(f.path) || /\.(test|spec)\.[tj]sx?$/.test(f.path)).map((f) => f.path);
  return [
    `# Test report: ${o.appName}`,
    "",
    table(["", ""], [
      ["Build", o.buildId],
      ["Result", verdictLine(v)],
      ["Checked", v?.checkedAt ? v.checkedAt.replace("T", " ").slice(0, 16) + " UTC" : "-"],
      ["Sandbox", e?.runner ? `Node ${e.runner.node}, ${e.runner.files} files, ${ms(e.runner.durationMs)} for the last check` : "-"],
      ["Repair rounds", String(v?.repairs ?? 0)],
      ["User journeys", j?.tested ? `${j.passed} passed, ${j.failed} failed, ${j.skipped} not judged` : "did not run"],
      ["Browser checks", b?.tested ? `${b.passed} passed, ${b.failed} failed, ${b.skipped} not judged` : "did not run"],
    ]),
    "",
    "## 1. How it was tested",
    "",
    "Build_Core copied the project into a clean, isolated sandbox with its own PostgreSQL database, installed it, built it for production, started it and then used it automatically: as a visitor, as a new user, as an administrator and as an attacker. When a step failed, the AI repair agent changed the code and the whole check ran again from the start.",
    "",
    "## 2. Build steps (last check)",
    table(["Step", "What it does", "Result", "Time", "Note"], (e?.steps ?? []).map((s) => [s.name, STEP_MEANING[s.name] ?? "", result(s.status), ms(s.ms), s.reason ?? ""])),
    "",
    "## 3. Pages and endpoints answered",
    table(["Address", "Kind", "HTTP status", "Result"], (e?.pages ?? []).map((p) => [p.route, p.kind, p.status, p.ok ? "✅ passed" : "❌ failed"])),
    "",
    `## 4. User journeys (${journeyRows.length})`,
    ...(attackCount ? [`The ${attackCount} logged-in attacks the journey tester also made are in SECURITY_REPORT.md.`, ""] : []),
    table(["Check", "Severity", "Address", "Result", "Evidence"], checkRows(journeyRows)),
    "",
    `## 5. Real-browser checks (${b?.checks.length ?? 0})`,
    table(["Check", "Severity", "Address", "Result", "Evidence"], checkRows(b?.checks ?? [])),
    "",
    "## 6. Accessibility, search engines and speed",
    a
      ? table(["Area", "Result"], [
          ["Accessibility (WCAG basics)", `${a.accessibility.blocking} blocking problem(s), ${a.accessibility.warnings} warning(s)`],
          ["Search engines", a.seo.findings.length ? a.seo.findings.slice(0, 8).map((f) => f.message).join("; ") : "titles, sitemap and robots.txt present"],
          ["JavaScript per page", a.performance.measured ? `budget ${a.performance.budgetKb} KB; ${a.performance.overBudget.length ? "over: " + a.performance.overBudget.map((p) => `${p.route} ${p.firstLoadKb} KB`).join(", ") : "every page within it"}` : "not measured"],
        ])
      : "_Not checked._",
    ...(a?.performance.measured ? ["", table(["Page", "First load JS"], a.performance.pages.slice(0, 40).map((p) => [p.route, `${p.firstLoadKb} KB`]))] : []),
    "",
    "## 7. Repair rounds",
    e?.rounds.length
      ? table(["Round", "Result", "Failed steps", "Files the repair agent changed"], e.rounds.map((r) => [r.round + 1, r.ok ? "✅ passed" : "❌ failed", r.failedSteps.join(", ") || "-", r.fixed.join(", ") || "-"]))
      : "_None._",
    "",
    "## 8. Not tested",
    ...notTested(v).map((x) => "- " + x),
    "",
    "## 9. Screenshots",
    v?.proof?.length
      ? table(["#", "Page", "Address", "File"], v.proof.map((p, i) => [i + 1, p.title, p.route, `screenshots/${i + 1}.jpg`]))
      : "_None: screenshots are taken only of a build that passed every browser check, when the studio stores them (README \"Proof screenshots\")._",
    ...(v?.proof?.length ? ["", "Taken in a real Chromium browser in the sandbox, right after the last check passed. The images are in `docs/screenshots/` of the ZIP and on the studio's Documents page; they are kept for 90 days."] : []),
    "",
    "## 10. Tests you can run yourself",
    `With the site running: \`npm run test:journeys\` repeats the user journeys and attacks against your own copy (see TESTING.md).${tests.length ? ` The project also has ${tests.length} test file(s): ${tests.slice(0, 10).map((t) => "`" + t + "`").join(", ")}.` : ""}`,
    "",
  ].join("\n");
}

/** Protections that are in the code, found by looking at the files (not promised). */
function protections(files: GenFile[], inv: Inventory): [string, string][] {
  const has = (path: string, re: RegExp) => files.some((f) => f.path === path && re.test(f.content));
  const any = (re: RegExp) => files.some((f) => re.test(f.content));
  const mw = inv.middleware;
  const rows: [string, string][] = [];
  if (mw.present) {
    rows.push(["Admin area closed to signed-out visitors (middleware)", mw.adminGate ? "yes: /admin pages and /api/admin" : "no"]);
    rows.push(["Private pages closed to signed-out visitors (middleware)", mw.privatePages.length ? mw.privatePages.join(", ") : "none listed"]);
    rows.push(["Requests from other sites that change data are refused (middleware)", mw.crossSiteGuard ? "yes, every POST / PUT / PATCH / DELETE except signed payment webhooks" : "no"]);
    rows.push(["Oversized requests refused (middleware)", mw.sizeLimit ? "yes (1 MB, uploads 8 MB)" : "no"]);
  }
  const admin = inv.apis.filter((a) => a.access === "admin");
  rows.push(["Admin endpoints check the session on the server", admin.length ? `${admin.length} endpoint(s) call requireAdmin()` : "no admin endpoints"]);
  rows.push(["Signed-in endpoints check the session on the server", `${inv.apis.filter((a) => a.access === "signed-in").length} endpoint(s)`]);
  rows.push(["Rate limits", `${inv.apis.filter((a) => a.rateLimited).length} of ${inv.apis.length} endpoints`]);
  rows.push(["Passwords stored as salted hashes", any(/\bhashPassword\b/) ? "yes (lib/security.ts)" : "no password sign-in found"]);
  rows.push(["Session cookie: HttpOnly, SameSite", has("lib/session.ts", /httpOnly/i) ? "yes (lib/session.ts)" : "not found"]);
  const headers = [...new Set([...mw.headers, ...(files.some((f) => /^next\.config\./.test(f.path) && /X-Frame-Options/.test(f.content)) ? ["X-Frame-Options (next.config)"] : [])])];
  rows.push(["Security headers on every answer", headers.length ? headers.join(", ") : "not found"]);
  return rows;
}

export function securityReportMarkdown(o: { appName: string; buildId: string; verification: VerificationRecord | null; files: GenFile[]; inv: Inventory }): string {
  const v = o.verification;
  const s = v?.security;
  const { anonymous: probes, loggedIn: attacks } = attacksOf(v);
  const deps = v?.evidence?.dependencies ?? [];
  return [
    `# Security report: ${o.appName}`,
    "",
    table(["", ""], [
      ["Build", o.buildId],
      ["Result", verdictLine(v)],
      ["Security gate", !s ? "not run" : s.blocked ? "❌ BLOCKED: must not be published until fixed" : "✅ passed: nothing blocks publishing"],
      ["Attack probes", s ? `${s.probes.passed} passed, ${s.probes.failed} failed, ${s.probes.skipped} not judged` : "-"],
      ["Dependencies", s?.audit ? `${s.audit.counts.critical} critical, ${s.audit.counts.high} high, ${s.audit.counts.moderate} moderate, ${s.audit.counts.low} low` : "-"],
      ["Secrets in the code", s ? `${s.secrets.blocking} found${s.secrets.testKeys ? ` (${s.secrets.testKeys} test key(s), allowed)` : ""}` : "-"],
    ]),
    ...(s?.reasons.length ? ["", "**Why it is blocked:**", ...s.reasons.map((r) => "- " + cell(r))] : []),
    "",
    "## 1. Method",
    "",
    "The running site was attacked automatically in the sandbox: as an anonymous visitor (anonymous probes), and signed in as one user trying to read or change another user's data, change prices or become an administrator (logged-in attacks). Its packages were checked against the npm advisory database, and every file was scanned for keys and passwords.",
    "",
    `## 2. Anonymous attack probes (${probes.length})`,
    table(["Check", "Severity", "Address", "Result", "Evidence"], checkRows(probes)),
    "",
    `## 3. Logged-in attacks (${attacks.length})`,
    table(["Check", "Severity", "Address", "Result", "Evidence"], checkRows(attacks)),
    "",
    "## 4. Dependencies",
    deps.length ? table(["Package", "Advisory", "Severity", "Direct", "Title"], deps.map((d) => [d.package, d.id, d.severity, d.direct ? "yes" : "no", d.title])) : s?.audit ? "_No known vulnerability in the installed packages._" : "_Not checked._",
    "",
    "## 5. Protections in the code",
    table(["Protection", "Found"], protections(o.files, o.inv)),
    "",
    "## 6. Who may call each endpoint",
    table(["Endpoint", "Who", "Rate limit", "Same-site only"], o.inv.apis.map((a) => [`${a.method} ${a.route}`, a.access, a.rateLimited ? "yes" : "-", a.checksOrigin ? "yes" : "-"])),
    "",
    "## 7. Not covered",
    "- A penetration test by a person, denial-of-service resistance, and the security settings of your host, domain and database provider.",
    "- Third-party services (payment, e-mail, storage) are trusted as configured.",
    "- Keep the packages up to date (`npm audit`) and never commit your `.env` file.",
    "",
  ].join("\n");
}
