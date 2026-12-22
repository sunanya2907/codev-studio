// The Software Requirements Specification, in the structure of ISO/IEC/IEEE 29148, built by code: every functional requirement is
// a page, an endpoint or a table that the code really has, and the traceability table names the file that implements it and the
// check that proved it. The AI's own description is kept as an appendix (product overview).
import type { VerificationRecord } from "@/lib/build/job-runner";
import type { SecurityProbe } from "@/lib/build/verify-types";
import type { Access, Inventory } from "@/lib/docs/inventory";
import { cell, plural, proofFor, proofText, table } from "@/lib/docs/md";

const WHO: Record<Access, string> = { public: "Anyone", "signed-in": "Signed-in users", admin: "Administrators" };
const pad = (n: number) => String(n).padStart(2, "0");

/** Every check of the build, plus "the page opened" for each address the sandbox opened (smoke step). */
export function allChecks(v: VerificationRecord | null): SecurityProbe[] {
  const smoke: SecurityProbe[] = (v?.evidence?.pages ?? []).map((p) => ({
    id: "opens",
    title: `${p.kind === "api" ? "Answers" : "Opens"} (HTTP ${p.status})`,
    severity: "high",
    status: p.ok ? "pass" : "fail",
    route: p.route,
  }));
  return [...smoke, ...(v?.evidence?.probes ?? []), ...(v?.journeys?.checks ?? []), ...(v?.browser?.checks ?? [])];
}

export function verdictLine(v: VerificationRecord | null): string {
  if (!v) return "Not verified: this build was not compiled and tested by Build_Core.";
  if (v.status === "skipped") return "Not verified: verification was off when this build was made.";
  if (v.status === "failed") return "Failed verification: this is a draft, not a delivered website.";
  return `Verified on ${v.checkedAt.slice(0, 10)}: compiled, started and tested by Build_Core${v.repairs ? ` (after ${v.repairs} repair round${v.repairs === 1 ? "" : "s"})` : ""}${v.degraded ? ", without a database (less proof than a full run)" : ""}.`;
}

export function srsMarkdown(o: { appName: string; idea: string; spec: string; inv: Inventory; verification: VerificationRecord | null; buildId: string }): string {
  const { inv, verification: v } = o;
  const checks = allChecks(v);
  const pageReqs = inv.pages.map((p, i) => ({ id: `FR-P-${pad(i + 1)}`, p, proof: proofFor(p.route, checks, "GET") }));
  const apiReqs = inv.apis.map((a, i) => ({ id: `FR-A-${pad(i + 1)}`, a, proof: proofFor(a.route, checks, a.method) }));
  const dataReqs = inv.models.map((m, i) => ({ id: `DR-${pad(i + 1)}`, m }));
  const count = (acc: Access) => `${plural(inv.pages.filter((p) => p.access === acc).length, "page")}, ${plural(inv.apis.filter((a) => a.access === acc).length, "endpoint")}`;
  const audit = v?.audit;
  const sec = v?.security;
  const tested = [...pageReqs, ...apiReqs].filter((r) => r.proof.status !== "not tested").length;

  const nfr: [string, string, string][] = [
    ["NFR-SEC-01", "Attacks from outside (admin access without the admin role, data of other users, leaking errors, missing security headers) are refused.", sec ? `${plural(sec.probes.passed, "attack probe")} passed, ${sec.probes.failed} failed (SECURITY_REPORT.md)` : "not tested"],
    ["NFR-SEC-02", "No dependency with a known critical or high vulnerability is shipped unless accepted.", sec?.audit ? `npm audit: ${sec.audit.counts.critical} critical, ${sec.audit.counts.high} high (${sec.audit.blocking} blocking)` : "not tested"],
    ["NFR-SEC-03", "No secret (key, password) is written in the code.", sec ? `${sec.secrets.blocking} found` : "not tested"],
    ["NFR-ACC-01", "Basic WCAG 2.1 checks: image alt text, form labels, button and link names, keyboard order, page language.", audit ? `${audit.accessibility.blocking} blocking problem(s), ${audit.accessibility.warnings} warning(s)` : "not tested"],
    ["NFR-PERF-01", `Every page loads at most ${audit?.performance.budgetKb ?? 250} KB of JavaScript on first visit.`, audit?.performance.measured ? `${audit.performance.overBudget.length} page(s) over the budget` : "not measured"],
    ["NFR-SEO-01", "Every page has a title, the site has a sitemap and robots.txt.", audit ? `${audit.seo.findings.length} finding(s)` : "not tested"],
  ];

  return [
    `# Software Requirements Specification: ${o.appName}`,
    "",
    table(["", ""], [
      ["Build", o.buildId],
      ["Status", verdictLine(v)],
      ["Made by", "Build_Core, from the project's code and its test results (not written by hand)"],
      ["Structure", "ISO/IEC/IEEE 29148 (requirements specification)"],
    ]),
    "",
    "## 1. Introduction",
    "",
    "### 1.1 Purpose",
    `This document lists what ${cell(o.appName)} does: its pages, its server endpoints, the data it keeps and the qualities it must have. Each requirement says who may use it and which automatic check proved it.`,
    "",
    "### 1.2 Scope (the idea it was built from)",
    "",
    "> " + cell(o.idea).slice(0, 1500),
    "",
    "### 1.3 Definitions",
    "- **Anyone**: a visitor who is not signed in.",
    "- **Signed-in user**: someone with an account who has signed in.",
    "- **Administrator**: a signed-in user with the ADMIN role.",
    "- **FR** functional requirement, **DR** data requirement, **NFR** non-functional requirement.",
    "",
    "### 1.4 Related documents",
    "- `DIAGRAMS.md`: site map, data model, API map and the tested journeys.",
    "- `TEST_REPORT.md`: every test that was run and its result.",
    "- `SECURITY_REPORT.md`: every attack check, the dependency audit and the protections built in.",
    "",
    "## 2. Overall description",
    "",
    "### 2.1 Product perspective",
    "A web application: Next.js (pages and server endpoints in one project), a PostgreSQL database through Prisma, and sign-in with a secure session cookie. It runs on any Node.js host or in Docker (see DEPLOY.md).",
    "",
    "### 2.2 Users",
    table(["User class", "Roles in the data", "Can reach"], [
      ["Anyone", "-", count("public")],
      ["Signed-in users", inv.roles.filter((r) => r !== "ADMIN").join(", ") || "USER", count("signed-in")],
      ["Administrators", "ADMIN", count("admin")],
    ]),
    "",
    "### 2.3 Assumptions",
    "- The administrator account is created by the seed script with ADMIN_EMAIL and ADMIN_PASSWORD (README.md).",
    "- Payments, e-mail and file storage use the providers set in `.env`; without them those features say so instead of failing silently.",
    "",
    "## 3. Requirements",
    "",
    `### 3.1 Pages (${pageReqs.length})`,
    table(["ID", "Page", "Who", "Requirement", "Proved by"], pageReqs.map((r) => [r.id, r.p.route, WHO[r.p.access], `${WHO[r.p.access]} can open ${r.p.title ? `"${r.p.title}"` : "this page"}${r.p.access === "public" ? "" : "; others are sent to sign in"}.`, proofText(r.proof)])),
    "",
    `### 3.2 Server endpoints (${apiReqs.length})`,
    table(["ID", "Endpoint", "Who", "Limits", "Proved by"], apiReqs.map((r) => [r.id, `${r.a.method} ${r.a.route}`, WHO[r.a.access], [r.a.rateLimited ? "rate-limited" : "", r.a.checksOrigin ? "same-site only" : ""].filter(Boolean).join(", ") || "-", proofText(r.proof)])),
    "",
    `### 3.3 Data (${dataReqs.length} tables)`,
    table(["ID", "Table", "Fields"], dataReqs.map((r) => [r.id, r.m.name, r.m.fields.filter((f) => !f.relation || f.foreignKey).map((f) => f.name + (f.id ? " (id)" : f.unique ? " (unique)" : f.optional ? " (optional)" : "")).join(", ")])),
    ...(inv.enums.length ? ["", "Fixed lists: " + inv.enums.map((e) => `**${e.name}**: ${e.values.join(", ")}`).join("; ") + "."] : []),
    "",
    "### 3.4 Quality requirements",
    table(["ID", "Requirement", "Result"], nfr),
    "",
    "## 4. Traceability",
    "",
    `${tested} of ${pageReqs.length + apiReqs.length} pages and endpoints were exercised by an automatic check. "Not tested automatically" does not mean it fails: test it by hand before going live.`,
    "",
    table(["Requirement", "Implemented in", "Checks", "Result"], [
      ...pageReqs.map((r) => [r.id, r.p.file, r.proof.checks.map((c) => c.id).join(", ") || "-", r.proof.status]),
      ...apiReqs.map((r) => [r.id, r.a.file, r.proof.checks.map((c) => c.id).join(", ") || "-", r.proof.status]),
    ]),
    "",
    "## Appendix A: product overview (written by the AI when the site was planned)",
    "",
    o.spec.trim().replace(/^# /gm, "### ").replace(/^## /gm, "#### "),
    "",
  ].join("\n");
}
