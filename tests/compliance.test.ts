// Phase 4c: docs/COMPLIANCE.md, the legal checklist of a site's kind of business, checked by code against its files. For each pack a
// site that has what the rules ask for (Done, with the file named) and one that lacks it (Missing, with what to add), plus what code
// can never see (Check yourself). Pure: synthetic projects, no AI, no database.
import { describe, expect, it } from "vitest";
import type { VerificationRecord } from "@/lib/build/job-runner";
import type { GenFile } from "@/lib/files";
import { inventory } from "@/lib/docs/inventory";
import { complianceAreas, complianceMarkdown, type ComplianceStatus } from "@/lib/docs/compliance";

const f = (path: string, content: string): GenFile => ({ path, content });
const page = (route: string, body: string) => f(`app${route === "/" ? "" : route}/page.tsx`, `"use client";\nexport default function P() { return <main>${body}</main>; }\n`);
const route = (path: string, methods: string[], body = "") => f(`app${path}/route.ts`, methods.map((m) => `export async function ${m}(req: Request) { ${body} return Response.json({}); }`).join("\n"));
const schema = (models: string) => f("prisma/schema.prisma", `datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n${models}`);
const USER = "model User {\n  id String @id\n  email String @unique\n}\n";

function check(idea: string, files: GenFile[], verification: VerificationRecord | null = null) {
  const areas = complianceAreas({ idea, files, inv: inventory(files), verification });
  const status = (id: string): ComplianceStatus | undefined => areas.flatMap((a) => a.items).find((i) => i.id === id)?.status;
  const note = (id: string) => areas.flatMap((a) => a.items).find((i) => i.id === id)?.note ?? "";
  return { areas, ids: areas.map((a) => a.id), status, note };
}
const passed = (attackStatus: "pass" | "fail"): VerificationRecord =>
  ({ status: "passed", journeys: { tested: true, checks: [{ id: "idor-appointments", title: "A patient cannot open another patient's appointment", severity: "high", status: attackStatus, group: "journey" }] }, evidence: { probes: [] } }) as unknown as VerificationRecord;

describe("which areas a site's checklist has", () => {
  it("every site gets personal data; children, health, selling online, food and location only when they apply", () => {
    expect(check("A personal travel blog", [page("/", "Hi")]).ids).toEqual(["data"]);
    expect(check("Coaching institute for NEET students", [page("/", "x")]).ids).toEqual(["data", "children"]);
    expect(check("A dental clinic", [page("/", "x")]).ids).toEqual(["data", "health"]);
    expect(check("A website for my plumbing business", [page("/", "x")]).ids).toEqual(["data"]); // a local business that sells nothing online
    expect(check("A bakery in Indore", [page("/", "x")]).ids).toEqual(["data", "food"]);
    expect(check("A corner shop with cart", [page("/", "x"), page("/checkout", "Pay")]).ids).toEqual(["data", "commerce"]);
    expect(check("Fleet tracking for our trucks", [page("/", "x")]).ids).toEqual(["data", "location"]);
  });
  it("sign-up consent and 'delete my data' are asked only of sites with accounts", () => {
    const blog = check("A personal travel blog", [page("/", "Hi")]);
    expect(blog.status("DP-2")).toBeUndefined();
    expect(blog.status("DP-3")).toBeUndefined();
    expect(blog.status("DP-1")).toBe("missing");
    expect(blog.status("DP-6")).toBe("check");
  });
});

describe("personal data", () => {
  it("privacy page, consent checkbox and delete / export routes are found; the security check counts only when it passed", () => {
    const files = [
      schema(USER),
      page("/privacy", "Write to our Data Protection Officer at privacy@example.in"),
      page("/register", `<input type="checkbox" required /> I agree to the <a href="/privacy">privacy notice</a>`),
      route("/api/me", ["GET", "DELETE"]),
      route("/api/me/export", ["GET"]),
      f("middleware.ts", `export function middleware() { const r = new Response(); r.headers.set("X-Frame-Options", "DENY"); r.headers.set("Content-Security-Policy", "default-src 'self'"); return r; }`),
    ];
    const ok = check("A community site", files, { status: "passed" } as VerificationRecord);
    for (const id of ["DP-1", "DP-2", "DP-3", "DP-4"]) expect(ok.status(id), id).toBe("done");
    expect(ok.note("DP-3")).toContain("/api/me");
    expect(ok.status("DP-5")).toBe("done");
    expect(check("A community site", files, null).status("DP-5")).toBe("check");
    expect(check("A community site", files, { status: "failed" } as VerificationRecord).status("DP-5")).toBe("missing");
    const noHeaders = files.filter((x) => x.path !== "middleware.ts");
    expect(check("A community site", noHeaders, { status: "passed" } as VerificationRecord).status("DP-5")).toBe("missing"); // passing alone is not enough
    const bad = check("A community site", [schema(USER), page("/register", "<input type='email' />")]);
    expect([bad.status("DP-1"), bad.status("DP-2"), bad.status("DP-3"), bad.status("DP-4")]).toEqual(["missing", "missing", "missing", "check"]);
  });
});

describe("children's data", () => {
  it("date of birth, guardian consent, the server's own age check, no trackers", () => {
    const good = check("Coaching institute for school students", [
      schema(`${USER}model Admission {\n  id String @id\n  dateOfBirth DateTime?\n  guardianName String?\n  guardianConsentAt DateTime?\n}\n`),
      route("/api/admissions", ["POST"], "const age = ageOf(body.dateOfBirth); if (age < 18 && !body.guardianConsent) return Response.json({ error: 'guardian' }, { status: 400 });"),
      page("/", "Courses"),
    ]);
    expect(["CH-1", "CH-2", "CH-3", "CH-4", "CH-5"].map(good.status)).toEqual(["done", "done", "done", "done", "check"]);
    const bad = check("School management for kids", [schema(USER), page("/", "x"), f("app/layout.tsx", `<script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>`)]);
    expect(["CH-1", "CH-2", "CH-3", "CH-4"].map(bad.status)).toEqual(["missing", "missing", "missing", "missing"]);
    expect(bad.note("CH-4")).toContain("app/layout.tsx");
  });
});

describe("healthcare", () => {
  const clinic = [
    schema(`${USER}model Appointment {\n  id String @id\n  consentAt DateTime?\n}\nmodel AuditLog {\n  id String @id\n  action String\n}\n`),
    page("/doctors/[id]", "Dr. Rao, MBBS. Reg. No. {doctor.licenseNumber}"),
    f("components/Footer.tsx", "This website does not give medical advice. In an emergency call 112."),
    route("/api/prescriptions/[id]", ["GET"], "await db.auditLog.create({ data: { action: 'read' } });"),
  ];
  it("registration number, the emergency notice, consent and the audit log are found; attacks decide 'own records only'", () => {
    const ok = check("A dental clinic", clinic, passed("pass"));
    for (const id of ["HC-1", "HC-3", "HC-4", "HC-5", "HC-6"]) expect(ok.status(id), id).toBe("done");
    expect(ok.status("HC-2")).toBe("check"); // no prescription page in this site
    expect(check("A dental clinic", clinic, passed("fail")).status("HC-6")).toBe("missing");
    expect(check("A dental clinic", clinic, null).status("HC-6")).toBe("check");
  });
  it("a prescription page without the registration number, and an audit table nobody writes, are flagged", () => {
    const files = [schema(`${USER}model AuditLog {\n  id String @id\n}\n`), page("/doctors/[id]", "Dr. Rao"), page("/prescriptions/[id]", "Medicines: {list}")];
    const r = check("Telemedicine for patients", files);
    expect([r.status("HC-1"), r.status("HC-2"), r.status("HC-3"), r.status("HC-4"), r.status("HC-5")]).toEqual(["missing", "missing", "missing", "missing", "check"]);
    expect(r.note("HC-5")).toContain("no code writes to it");
  });
});

describe("selling online", () => {
  it("contact details, grievance officer, refund / shipping / terms pages and the price break-up", () => {
    const shop = [
      schema(`${USER}model Order {\n  id String @id\n}\n`),
      f("components/Footer.tsx", `{s["contact.address"]} {s["contact.phone"]} <h3>Grievance officer</h3>`),
      page("/refund-policy", "Returns within 7 days"),
      page("/shipping", "Delivery in 3 days"),
      page("/terms", "Terms"),
      page("/checkout", "Subtotal {sub} GST {tax} Delivery {fee}"),
    ];
    const ok = check("Handloom saree store with cart", shop);
    expect(["EC-1", "EC-2", "EC-3", "EC-4", "EC-5", "EC-6", "EC-7"].map(ok.status)).toEqual(["done", "done", "done", "done", "done", "done", "check"]);
    const bad = check("Handloom saree store with cart", [schema(`${USER}model Order {\n  id String @id\n}\n`), page("/checkout", "Total {total}")]);
    expect(["EC-1", "EC-2", "EC-3", "EC-4", "EC-5", "EC-6"].map(bad.status)).toEqual(["check", "missing", "missing", "missing", "missing", "missing"]);
  });
});

describe("food businesses and location tracking", () => {
  it("FSSAI number and veg marks are found; allergens are left to the owner when absent", () => {
    const ok = check("A bakery in Indore", [page("/menu", "{item.isVeg ? 'veg' : 'non-veg'}"), f("components/Footer.tsx", "FSSAI Lic. No. {s['business.fssai']}")]);
    expect(["FD-1", "FD-2", "FD-3", "FD-4"].map(ok.status)).toEqual(["done", "done", "check", "check"]);
    expect(["FD-1", "FD-2"].map(check("A bakery in Indore", [page("/menu", "Cakes")]).status)).toEqual(["missing", "missing"]);
  });
  it("sharing switched on by the person, hashed device keys, deleted history, expiring links; children are flagged", () => {
    const fleet = [
      schema(`${USER}model Device {\n  id String @id\n  apiKeyHash String\n}\nmodel ShareLink {\n  id String @id\n  tokenHash String @unique\n  expiresAt DateTime\n}\n`),
      page("/track", "<button>Start sharing</button><button>Stop sharing</button> Sharing your location"),
      route("/api/admin/cleanup", ["POST"], "await db.locationPoint.deleteMany({ where: { recordedAt: { lt: cutoff } } });"),
    ];
    const ok = check("Fleet tracking for our trucks", fleet);
    expect(["LT-1", "LT-2", "LT-3", "LT-4"].map(ok.status)).toEqual(["done", "done", "done", "done"]);
    expect(ok.status("LT-5")).toBeUndefined();
    expect(check("School bus tracking for parents to see their child", fleet).status("LT-5")).toBe("check");
    const bad = check("Fleet tracking for our trucks", [schema(`${USER}model Device {\n  id String @id\n  apiKey String\n}\n`), page("/track", "Map")]);
    expect(["LT-1", "LT-2", "LT-3"].map(bad.status)).toEqual(["missing", "missing", "missing"]);
    expect(bad.status("LT-4")).toBeUndefined(); // no share links in this site
  });
});

describe("the document", () => {
  it("says what it is not, counts what the tables list, and numbers its areas", () => {
    const md = complianceMarkdown({ appName: "Rao Dental", buildId: "b9", idea: "A dental clinic", files: [page("/", "x")], inv: inventory([page("/", "x")]), verification: null });
    expect(md).toContain("# Compliance checklist: Rao Dental");
    expect(md).toContain("**not legal advice and not a certificate**");
    expect(md).toContain("## 1. Personal data");
    expect(md).toContain("## 2. Healthcare");
    const rows = md.split("\n").filter((l) => /^\| [A-Z]{2}-\d \|/.test(l));
    const n = (label: string) => rows.filter((r) => r.includes(label)).length;
    const head = /\*\*(\d+) done, (\d+) missing, (\d+) to check yourself\*\*/.exec(md)!;
    expect([Number(head[1]), Number(head[2]), Number(head[3])]).toEqual([n("✅ Done"), n("❌ Missing"), n("👀 Check yourself")]);
    expect(rows.length).toBe(13); // 5 personal data items (no accounts: no sign-up consent, no delete-my-data) + 8 healthcare
  });
});
