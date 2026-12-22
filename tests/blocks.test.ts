// The studio side of the integration blocks (lib/blocks): which blocks a build gets, how their files and Prisma models are written
// into a generated project, what each agent is told, and that the Fixer can never change them. The blocks' own behaviour (payments,
// webhooks, Google sign-in, uploads ...) is run for real in tests/blocks-run.test.ts.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyBlockFiles, applyBlockSchema, BLOCKS, blockById, blockIds, blockIssues, blockProtectedPaths, blockRules, blocksFor, integrationsGuide, selectBlocks, type BlockId } from "@/lib/blocks";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { parseFiles } from "@/lib/files";
import { assembleProject, fixerProtectedPaths } from "@/lib/project";
import { qualityIssues } from "@/lib/quality";
import { scanSecrets } from "@/lib/build/security/secrets";
import { backendPrompt, contractPrompt, customizePrompt, databasePrompt, frontendPrompt } from "@/lib/agents";
import { secureScaffoldFiles } from "@/lib/secure-scaffold";
import { schemaGuard } from "../sandbox/runner.mjs";

const all = (...ids: BlockId[]) => ids.map(blockById);
const ids = (idea: string, shop = false) => blockIds(blocksFor({ idea, shop }));
const SCHEMA = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id           String    @id @default(cuid())
  email        String    @unique
  name         String
  passwordHash String
  role         String    @default("USER")
  blockedAt    DateTime?
}

model Order {
  id     String @id @default(cuid())
  status String @default("PENDING")
  total  Int
}
`;

describe("blocks: the sources are the files under blocks/", () => {
  it("lib/blocks/sources.ts matches blocks/ exactly (run node scripts/sync-blocks.mjs after changing a block)", () => {
    const root = path.resolve("blocks");
    for (const block of readdirSync(root)) {
      const walk = (d: string, base = ""): string[] => readdirSync(d).flatMap((n) => (statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n), base + n + "/") : [base + n]));
      const files = walk(path.join(root, block));
      expect(Object.keys(BLOCK_SOURCES[block] ?? {}).sort(), block).toEqual(files.sort());
      for (const f of files) expect(BLOCK_SOURCES[block][f], `${block}/${f}`).toBe(readFileSync(path.join(root, block, f), "utf8").replace(/\r\n/g, "\n"));
    }
  });
  it("every file a block declares exists, and every block file is declared", () => {
    for (const b of BLOCKS) {
      const declared = new Set([...b.frontend, ...b.backend]);
      expect([...declared].sort(), b.id).toEqual(Object.keys(BLOCK_SOURCES[b.id]).sort());
    }
  });
});

describe("blocks: which blocks a build gets", () => {
  it("from the idea, in plain words, without false alarms", () => {
    expect(ids("An online shop for handmade sarees with UPI checkout")).toEqual(expect.arrayContaining(["payments"]));
    expect(ids("A clinic website where patients book appointments")).toEqual(["notifications", "maps"]);
    expect(ids("A job portal where candidates upload their resume")).toEqual(["uploads"]);
    expect(ids("A school portal with login with Google for students")).toEqual(["maps", "google-login"]);
    expect(ids("A personal blog in order to share my travel stories")).toEqual([]); // "in order to" is not an order
    expect(ids("A portfolio website for a photographer")).toEqual([]);
  });
  it("every shop gets payments, even when the idea never says 'pay'", () => {
    expect(ids("A website for my bakery", false)).toEqual(["business-info"]); // a local business: WhatsApp, call, hours (Phase 4c)
    expect(ids("A website for my bakery", true)).toEqual(["payments", "business-info"]);
    expect(ids("A website for my yoga blog", true)).toEqual(["payments"]);
  });
  it("a block the code already uses stays selected (a later customization never drops it)", () => {
    const backend = applyBlockFiles("=== FILE: app/api/ping/route.ts ===\nexport {}\n", "backend", all("google-login"));
    expect(blockIds(selectBlocks("A recipe site", backend))).toEqual(["google-login"]);
    expect(blockIds(selectBlocks("A recipe site", 'import PlaceMap from "@/components/PlaceMap";'))).toEqual(["maps"]);
  });
});

describe("blocks: files written into the project", () => {
  const be = "=== FILE: app/api/orders/route.ts ===\nexport async function POST() { return Response.json({}); }\n\n=== FILE: lib/payments.ts ===\nexport const fake = 1; // the AI tried to write its own\n\n=== FILE: lib/payment-hooks.ts ===\nexport async function onPaymentPaid() { /* bookings */ }\n";
  it("backend: block files are added, an AI copy of an owned file is replaced, the AI's payment hook is kept, INTEGRATIONS.md is written", () => {
    const out = parseFiles(applyBlockFiles(be, "backend", all("payments")), "app/api/route.ts");
    const get = (p: string) => out.find((f) => f.path === p)?.content;
    expect(get("lib/payments.ts")).toBe(BLOCK_SOURCES.payments["lib/payments.ts"].trim());
    expect(get("lib/payment-hooks.ts")).toContain("/* bookings */");
    expect(get("app/api/webhooks/razorpay/route.ts")).toBe(BLOCK_SOURCES.payments["app/api/webhooks/razorpay/route.ts"].trim());
    expect(get("app/api/orders/route.ts")).toContain("POST");
    expect(get("INTEGRATIONS.md")).toMatch(/RAZORPAY_WEBHOOK_SECRET/);
    expect(out.some((f) => f.path === "components/PayButton.tsx")).toBe(false); // the frontend part gets that one
  });
  it("without an AI hook the default one (orders) is written; running it twice changes nothing", () => {
    const once = applyBlockFiles("=== FILE: app/api/x/route.ts ===\nexport {}\n", "backend", all("payments", "notifications"));
    expect(applyBlockFiles(once, "backend", all("payments", "notifications"))).toBe(once);
    expect(parseFiles(once, "x").find((f) => f.path === "lib/payment-hooks.ts")?.content).toBe(BLOCK_SOURCES.payments["lib/payment-hooks.ts"].trim());
  });
  it("frontend: components and browser helpers only; no blocks means no change at all", () => {
    const fe = "=== FILE: app/page.tsx ===\nexport default function P() { return null; }\n";
    const paths = parseFiles(applyBlockFiles(fe, "frontend", BLOCKS), "app/page.tsx").map((f) => f.path).sort();
    expect(paths).toEqual([
      "app/page.tsx",
      "components/BusinessJsonLd.tsx",
      "components/ContactBar.tsx",
      "components/FileUpload.tsx",
      "components/GoogleButton.tsx",
      "components/HoursTable.tsx",
      "components/NotificationBell.tsx",
      "components/OpenNow.tsx",
      "components/PayButton.tsx",
      "components/PlaceMap.tsx",
      "components/admin/HoursEditor.tsx",
      "lib/local-business.ts",
      "lib/maps.ts",
      "lib/pay-client.ts",
      "lib/payment-types.ts",
    ]);
    expect(applyBlockFiles(fe, "frontend", [])).toBe(fe);
  });
  it("the assembled project contains the blocks, and the Fixer may change none of them except the payment hook", () => {
    const project = assembleProject({ spec: "# Shop\n", qa: "", frontend: applyBlockFiles("=== FILE: app/page.tsx ===\nx\n", "frontend", BLOCKS), backend: applyBlockFiles("=== FILE: app/api/a/route.ts ===\nx\n", "backend", BLOCKS), database: applyBlockSchema(SCHEMA, BLOCKS) });
    expect(project.rejected).toEqual([]);
    const paths = new Set(project.files.map((f) => f.path));
    for (const b of BLOCKS) for (const p of [...b.frontend, ...b.backend]) expect(paths.has(p), p).toBe(true);
    const locked = fixerProtectedPaths();
    for (const p of ["lib/payments.ts", "lib/payment-signatures.ts", "app/api/webhooks/stripe/route.ts", "app/api/auth/google/callback/route.ts", "lib/file-check.ts", "app/api/files/[id]/route.ts", "components/PayButton.tsx", "INTEGRATIONS.md"]) expect(locked.has(p), p).toBe(true);
    expect(locked.has("lib/payment-hooks.ts")).toBe(false); // the AI writes this one for bookings, courses ...
    expect(blockProtectedPaths().has("lib/payment-hooks.ts")).toBe(false);
  });
  it("the setup guide lists every setting of the selected blocks and nothing of the others", () => {
    const g = integrationsGuide(all("payments", "google-login"));
    for (const k of ["RAZORPAY_KEY_ID", "STRIPE_WEBHOOK_SECRET", "GOOGLE_CLIENT_ID", "/api/webhooks/razorpay", "/api/auth/google/callback"]) expect(g).toContain(k);
    expect(g).not.toContain("UPLOAD_MAX_MB");
  });
});

describe("blocks: Prisma models", () => {
  it("adds the models and User.googleId; the result passes the sandbox's schema guard", () => {
    const s = applyBlockSchema(SCHEMA, BLOCKS);
    for (const m of ["Payment", "Notification", "Upload"]) expect(s.match(new RegExp(`^model ${m} \\{`, "gm")), m).toHaveLength(1);
    expect(s).toMatch(/model User \{[\s\S]*googleId\s+String\?\s+@unique[\s\S]*?\n\}/);
    expect(s).toContain("model Order {");
    expect(schemaGuard(s)).toEqual([]);
  });
  it("replaces a Payment model the AI wrote itself, adds nothing twice, and is stable when run again", () => {
    const ai = SCHEMA + "\nmodel Payment {\n  id String @id\n  orderId String\n}\n";
    const once = applyBlockSchema(ai, all("payments", "google-login"));
    expect(once.match(/^model Payment \{/gm)).toHaveLength(1);
    expect(once).not.toContain("orderId String");
    expect(applyBlockSchema(once, all("payments", "google-login"))).toBe(once);
    expect(once.match(/googleId/g)).toHaveLength(1);
    const withField = SCHEMA.replace("blockedAt    DateTime?", "blockedAt    DateTime?\n  googleId     String?   @unique");
    expect(applyBlockSchema(withField, all("google-login")).match(/googleId/g)).toHaveLength(1);
  });
  it("blocks without models leave the schema alone; an empty schema stays empty", () => {
    expect(applyBlockSchema(SCHEMA, all("maps"))).toBe(SCHEMA);
    expect(applyBlockSchema("", BLOCKS)).toBe("");
  });
});

describe("blocks: what the agents are told", () => {
  it("each agent gets the rules of the selected blocks only, and no rules when there are none", () => {
    const blocks = all("payments", "google-login");
    expect(blockRules("frontend", [])).toBe("");
    const fe = frontendPrompt("CONTRACT", false, false, false, 0, { blocks });
    expect(fe).toContain('import PayButton from "@/components/PayButton"');
    expect(fe).toContain('import GoogleButton from "@/components/GoogleButton"');
    expect(fe).not.toContain("NotificationBell");
    const be = backendPrompt("CONTRACT", false, false, { blocks });
    expect(be).toContain('import { startPayment, siteOrigin } from "@/lib/payments"');
    expect(be).toMatch(/NEVER set a status to PAID anywhere else/);
    expect(be).not.toMatch(/createCheckoutSession\(\{ items from the order lines/); // the old card-only rule is gone
    expect(databasePrompt("CONTRACT", false, false, { blocks })).toMatch(/do NOT define a Payment model/);
    expect(contractPrompt("idea", false, false, { blocks })).toMatch(/POST \/api\/webhooks\/razorpay/);
    expect(frontendPrompt("CONTRACT", false, false, false, 0, {})).not.toContain("INTEGRATIONS PROVIDED BY CODE");
  });
  it("customizations get the same rules for code modules, not for the spec", () => {
    const c = { idea: "x", instruction: "y", currentCode: "z", blocks: all("uploads") };
    expect(customizePrompt("backend", c)).toContain("db.upload.findFirst({ where: { id: fileId, ownerId: user.id }");
    expect(customizePrompt("spec", c)).not.toContain("INTEGRATIONS PROVIDED BY CODE");
  });
});

describe("blocks: checks that the AI used them", () => {
  it("setting PAID outside the payment hook is reported; the hook, admin routes and the blocks themselves are fine", () => {
    const backend = applyBlockFiles(
      [
        "=== FILE: app/api/orders/[id]/confirm/route.ts ===\nawait db.order.update({ where: { id }, data: { status: \"PAID\" } });",
        "=== FILE: app/api/admin/orders/[id]/route.ts ===\nawait db.order.update({ where: { id }, data: { status: 'PAID' } }); // cash on delivery",
      ].join("\n\n"),
      "backend",
      all("payments"),
    );
    expect(blockIssues("", backend, all("payments")).backend.map((i) => i.file)).toEqual(["app/api/orders/[id]/confirm/route.ts"]);
  });
  it("a navbar without the bell, login without Google, contact without the map are reported", () => {
    const fe = ["=== FILE: components/Navbar.tsx ===\nexport default function N() { return null; }", "=== FILE: app/login/page.tsx ===\nexport default function L() { return null; }", "=== FILE: app/contact/page.tsx ===\nexport default function C() { return null; }"].join("\n\n");
    const files = blockIssues(applyBlockFiles(fe, "frontend", BLOCKS), "", BLOCKS).frontend.map((i) => i.file);
    expect(files).toEqual(["components/Navbar.tsx", "app/login/page.tsx", "app/contact/page.tsx"]);
    const good = fe.replace("export default function N()", 'import NotificationBell from "@/components/NotificationBell";\nexport default function N()');
    expect(blockIssues(good, "", all("notifications")).frontend).toEqual([]);
  });
});

describe("blocks: they pass the studio's own checks", () => {
  it("the quality checks find nothing in the block files (they must never trigger a repair round)", () => {
    const fe = applyBlockFiles("=== FILE: app/page.tsx ===\n\"use client\";\nexport default function P() { return <main>Home</main>; }\n", "frontend", BLOCKS);
    const be = applyBlockFiles("=== FILE: app/api/ping/route.ts ===\nexport async function GET() { return Response.json({ ok: true }); }\n", "backend", BLOCKS);
    const found = qualityIssues(fe, be, true);
    const inBlocks = (list: { file: string }[]) => list.filter((i) => blockProtectedPaths().has(i.file) || i.file === "lib/payment-hooks.ts");
    expect(inBlocks(found.frontend)).toEqual([]);
    expect(inBlocks(found.backend)).toEqual([]);
    // ... because block files are skipped, not because the checks are blind: the same OAuth route written by the AI is inspected
    const copy = "=== FILE: app/api/auth/sso/route.ts ===\n" + BLOCK_SOURCES["google-login"]["app/api/auth/google/route.ts"];
    expect(qualityIssues("", copy, false).backend.map((i) => i.file)).toContain("app/api/auth/sso/route.ts");
  });
  it("the secret scan of the build finds nothing in them", () => {
    const files = Object.values(BLOCK_SOURCES).flatMap((b) => Object.entries(b).map(([p, content]) => ({ path: p, content })));
    expect(scanSecrets(files)).toEqual([]);
  });
  it("the generated site's security header allows Razorpay's window and the maps, and nothing else is framed", () => {
    const mw = secureScaffoldFiles().find((f) => /middleware\.ts$/.test(f.path))!.content;
    expect(mw).toContain("https://checkout.razorpay.com");
    expect(mw).toMatch(/"frame-src 'self' https:\/\/api\.razorpay\.com https:\/\/checkout\.razorpay\.com https:\/\/www\.openstreetmap\.org https:\/\/www\.google\.com"/);
    expect(mw).toContain("frame-ancestors 'none'");
  });
});
