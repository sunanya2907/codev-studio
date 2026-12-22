// The India pack (lib/india-pack.ts): which ideas are for India, what the agents are told, and the files it writes into a generated
// website. The files are run here exactly as the website gets them: money, GST, UPI links, QR codes (read back by a small reader
// below), invoices and the DPDP privacy texts; and they go through the TypeScript compiler with strict settings.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyIndiaFiles, applyIndiaSchema, hasIndiaPack, INDIA_MODELS, INDIA_RULES, indiaFiles, isIndiaIdea } from "@/lib/india-pack";
import { applyBlockSchema, BLOCKS } from "@/lib/blocks";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { parseFiles } from "@/lib/files";
import { assembleProject } from "@/lib/project";
import { qualityIssues } from "@/lib/quality";
import { scanSecrets } from "@/lib/build/security/secrets";
import { a11yFindingsOf } from "@/lib/build/audit";
import { convertSchema, DB_ENGINES, type DbEngine } from "@/lib/db-engines";

const PATHS = ["app/privacy/dpdp.ts", "components/UpiQr.tsx", "lib/india.ts", "lib/invoice.ts", "lib/qr.ts", "lib/upi.ts"];
const PACK = new Map(indiaFiles().map((f) => [f.path, f.content]));

// Runs the pack's files: "@/lib/india" is the generated lib/india.ts, "react" is the studio's React.
const studioRequire = createRequire(import.meta.url);
const loaded = new Map<string, any>();
function load(id: string): any {
  if (!id.startsWith("@/")) return studioRequire(id);
  const file = [id.slice(2) + ".ts", id.slice(2) + ".tsx"].find((p) => PACK.has(p));
  if (!file) throw new Error("the pack has no file for " + id);
  if (!loaded.has(file)) {
    const js = ts.transpileModule(PACK.get(file)!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const mod = { exports: {} as any };
    loaded.set(file, mod.exports);
    new Function("require", "module", "exports", js)(load, mod, mod.exports);
  }
  return loaded.get(file);
}
const india = load("@/lib/india");
const upi = load("@/lib/upi");
const qr = load("@/lib/qr");
const inv = load("@/lib/invoice");
const dpdp = load("@/app/privacy/dpdp");

// The same "random" numbers on every run.
function numbers(seed: number): (max: number) => number {
  let s = seed;
  return (max) => (s = (s * 1103515245 + 12345) % 2147483648) % max;
}

describe("which ideas are for India", () => {
  it.each([
    "An online store for handmade sarees",
    "Invoice tool with GSTIN and HSN codes",
    "Tiffin service with UPI payment",
    "A clinic in Pune",
    "Coaching institute for JEE students",
    "पुणे में ऑनलाइन किराना दुकान",
    "Website for a temple trust in Tamil Nadu",
    "Checkout asks for name, address and pincode",
    "A store that charges GST on every order",
    "Rooms from ₹1,500 a night",
    "Plans from Rs. 499 per month",
    "Donations in rupees",
    "Shop with prices in INR",
    "A news site in Hindi and English",
    "Call us on +91 98765 43210",
    "Visa consultancy in Punjab for students going to Canada",
    "Online store in Mumbai that also ships to customers in the UK",
    "Tours of Delhi, Agra and Jaipur for visitors from Europe",
    "Gym in New Delhi with a login for members",
    "A platform for farmers across India",
  ])("yes: %s", (idea) => expect(isIndiaIdea(idea)).toBe(true));

  it.each([
    "",
    "A bakery in Berlin",
    "A gym website with class booking",
    "Contact us page for a law firm in the US",
    "A hardware shop in Indianapolis, Indiana",
    "Cruises in the Indian Ocean",
    "Craft beer shop with India pale ale and stout",
    "Smart lock app that opens the door with a PIN code",
    "GST calculator for small businesses in Australia",
    "Grocery delivery in Kathmandu, prices in rupees",
    "Goal tracking app",
    "Kerala restaurant in Dubai",
    "CBSE school in Dubai",
    "Biryani house in Hyderabad, Pakistan",
    "काठमाडौंमा रेस्टुरेन्ट",
    "Online store with Razorpay for customers in the USA",
  ])("no: %s", (idea) => expect(isIndiaIdea(idea)).toBe(false));
});

describe("what the agents are told", () => {
  it("names every file of the pack, and only functions that really exist", () => {
    for (const p of PATHS) expect(INDIA_RULES, p).toContain(p);
    const exported = new Set([india, upi, inv, dpdp].flatMap((m) => Object.keys(m)));
    const named = "formatINR rupeesToPaise validIndianMobile normalizeIndianMobile validPincode INDIAN_STATES findIndianState toIST validGSTIN validVPA buildInvoice INVOICE_HEADERS invoiceSeller issueInvoice renderInvoiceHtml dpdpInfo dpdpNotice dpdpConsent dpdpMissing DPDP_OWNER_NOTE".split(" ");
    for (const n of named) {
      expect(INDIA_RULES, n).toContain(n);
      expect(exported.has(n), n + " is exported").toBe(true);
    }
  });
  it("says that a UPI link is never proof of payment, in the rules, in the code and to the customer", () => {
    expect(INDIA_RULES).toMatch(/NEVER proof of payment/);
    expect(INDIA_RULES).toMatch(/Never set PAID because of a customer's button, transaction number \(UTR\) or screenshot/);
    expect(PACK.get("lib/upi.ts")).toMatch(/NEVER PROOF OF PAYMENT/);
    expect(upi.UPI_NOT_PROOF).toMatch(/confirmed only after we have checked that the money arrived/);
  });
  it("stays short (every agent call carries it)", () => expect(INDIA_RULES.length).toBeLessThan(6500));
});

describe("files written into a website", () => {
  it("six files; each part has everything its files import", () => {
    expect([...PACK.keys()].sort()).toEqual(PATHS);
    for (const part of ["frontend", "backend"] as const) {
      const files = indiaFiles(part);
      const here = new Set(files.map((f) => f.path.replace(/\.tsx?$/, "")));
      for (const f of files) {
        expect(f.content, f.path).toContain("Written by Build_Core");
        for (const m of f.content.matchAll(/from "@\/([^"]+)"/g)) expect(here.has(m[1]), `${part}: ${f.path} needs ${m[1]}`).toBe(true);
      }
    }
    expect(new Set([...indiaFiles("frontend"), ...indiaFiles("backend")].map((f) => f.path)).size).toBe(PATHS.length);
  });
  it("replaces what the AI wrote under the same name, keeps everything else, and can run twice", () => {
    const blob = "=== FILE: app/page.tsx ===\nexport default function Home() { return <main>Home</main>; }\n\n=== FILE: lib/india.ts ===\nexport const formatINR = (n: number) => '₹' + n;\n";
    const once = applyIndiaFiles(blob, "frontend");
    const files = parseFiles(once, "app/page.tsx");
    expect(files.find((f) => f.path === "app/page.tsx")!.content).toContain("<main>Home</main>");
    for (const f of indiaFiles("frontend")) expect(files.find((x) => x.path === f.path)?.content, f.path).toBe(f.content);
    expect(applyIndiaFiles(once, "frontend")).toBe(once);
    expect(parseFiles(applyIndiaFiles("", "backend"), "app/api/route.ts").map((f) => f.path)).toEqual(indiaFiles("backend").map((f) => f.path));
  });
  it("hasIndiaPack: only a project that already has the pack's own files", () => {
    expect(hasIndiaPack(applyIndiaFiles("=== FILE: app/page.tsx ===\nexport default function Home() { return null; }\n", "frontend"))).toBe(true);
    expect(hasIndiaPack(undefined, "", applyIndiaFiles("", "backend"))).toBe(true);
    expect(hasIndiaPack("=== FILE: lib/india.ts ===\nexport const formatINR = (n: number) => '₹' + n;\n")).toBe(false); // written by the AI
    expect(hasIndiaPack("=== FILE: lib/money.ts ===\n// Written by Build_Core, not by the AI.\n")).toBe(false);
    expect(hasIndiaPack(null, undefined, "", "   ")).toBe(false);
  });
  it("reach the project unchanged", () => {
    const project = assembleProject({ spec: "# Shop\n", qa: "", frontend: applyIndiaFiles("", "frontend"), backend: applyIndiaFiles("", "backend"), database: "" });
    expect(project.rejected).toEqual([]);
    for (const [p, content] of PACK) expect(project.files.find((f) => f.path === p)?.content, p).toBe(content);
  });
  it("contain nothing that looks like a secret, no address of another website, and nothing the studio's own checks complain about", () => {
    expect(scanSecrets(indiaFiles())).toEqual([]);
    for (const [p, content] of PACK) expect(content, p).not.toMatch(/https?:\/\/|\bfetch\(|dangerouslySetInnerHTML|\beval\(/);
    const report = qualityIssues(applyIndiaFiles("", "frontend"), applyIndiaFiles("", "backend"), false);
    expect([...report.frontend, ...report.backend].filter((i) => PACK.has(i.file))).toEqual([]);
    expect(indiaFiles().flatMap(a11yFindingsOf)).toEqual([]); // labels, names of buttons and links, alt texts
  });

  const SCHEMA = `generator client {\n  provider = "prisma-client-js"\n}\n\nmodel User {\n  id       String    @id\n  invoices Invoice[]\n  orders   Order[]\n}\n\nmodel Invoice {\n  id     String @id\n  user   User   @relation(fields: [userId], references: [id])\n  userId String\n}\n\nmodel Order {\n  id      String   @id\n  invoice Invoice? @relation("x")\n  user    User     @relation(fields: [userId], references: [id])\n  userId  String\n}\n`;
  it("the invoice tables replace tables of the same name, together with the fields that point to them", () => {
    const out = applyIndiaSchema(SCHEMA);
    expect(out.match(/^model Invoice \{/gm)).toHaveLength(1);
    expect(out).toContain(INDIA_MODELS);
    expect(out).not.toMatch(/invoices\s+Invoice\[\]|invoice\s+Invoice\?/);
    expect(out).toMatch(/orders\s+Order\[\]/);
    expect(applyIndiaSchema(out)).toBe(out);
    expect(applyIndiaSchema("")).toBe("");
  });
  it("the invoice tables survive a later change of the integration blocks, in any order", () => {
    const both = applyIndiaSchema(applyBlockSchema(SCHEMA, BLOCKS));
    for (const s of [both, applyBlockSchema(both, BLOCKS), applyIndiaSchema(applyBlockSchema(both, BLOCKS)), applyBlockSchema(applyIndiaSchema(SCHEMA), BLOCKS)]) {
      for (const model of ["Invoice", "InvoiceCounter", "Payment", "Notification", "User", "Order"]) expect(s.match(new RegExp(`^model ${model} \\{`, "gm")), model).toHaveLength(1);
    }
    expect(applyIndiaSchema(applyBlockSchema(both, BLOCKS))).toBe(both);
  });
});

describe("the invoice tables on every database a deploy can convert the site to (lib/db-engines.ts)", () => {
  const URLS: Record<DbEngine, string> = {
    postgresql: "postgresql://u:p@h:5432/d",
    mysql: "mysql://u:p@h:3306/d",
    sqlserver: "sqlserver://h:1433;database=d;user=u;password=p;encrypt=true",
    cockroachdb: "postgresql://u:p@h:26257/d",
    sqlite: "file:./data/site.db",
    mongodb: "mongodb+srv://u:p@c.example.net/d",
  };
  // Prisma's own check of a schema (offline, no database); started through Node, which works the same on Windows and Linux
  function prismaValidate(schema: string, engine: DbEngine): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-india-prisma-"));
    fs.writeFileSync(path.join(dir, "schema.prisma"), schema);
    try {
      execFileSync(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), "validate", "--schema", path.join(dir, "schema.prisma")], {
        env: { ...process.env, DATABASE_URL: URLS[engine], PRISMA_HIDE_UPDATE_MESSAGE: "1" },
        stdio: "pipe",
        encoding: "utf8",
      });
      return "ok";
    } catch (e) {
      const x = e as { stdout?: string; stderr?: string; message?: string };
      return (String(x.stdout ?? "") + String(x.stderr ?? "") || String(x.message)).replace(/\u001b\[[0-9;]*m/g, "");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  const site = applyIndiaSchema(applyBlockSchema(
    'generator client {\n  provider = "prisma-client-js"\n}\n\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n\n' +
      "model User {\n  id           String   @id @default(cuid())\n  email        String   @unique\n  name         String\n  passwordHash String\n  role         String   @default(\"USER\")\n  createdAt    DateTime @default(now())\n}\n\n" +
      "model Order {\n  id        String   @id @default(cuid())\n  userId    String\n  status    String   @default(\"PENDING\")\n  total     Int\n  createdAt DateTime @default(now())\n\n  @@index([userId])\n}\n",
    BLOCKS,
  ));
  it("the invoice is kept as text, not as a JSON column (SQL Server and SQLite have none)", () => {
    expect(INDIA_MODELS).not.toMatch(/\bJson\b/);
    expect(INDIA_MODELS).toMatch(/^\s+data\s+String\s+@db\.Text$/m);
  });
  it.each([...DB_ENGINES])("%s: converted without problems, and Prisma itself finds it valid", (engine) => {
    const c = convertSchema(site, engine);
    expect(c.problems).toEqual([]);
    expect(/^model Invoice \{[\s\S]*?^\}/m.exec(c.schema)?.[0]).toMatch(/^\s+data\s+String\b/m);
    expect(prismaValidate(c.schema, engine)).toBe("ok");
  });
  it("the check is real: a mistake in the schema is found", () => {
    expect(prismaValidate(site.replace("last   Int", "last   Integer"), "postgresql")).toMatch(/Integer/);
  });
});

describe("money", () => {
  it.each([
    [0, "₹0.00"],
    [1, "₹0.01"],
    [99, "₹0.99"],
    [100, "₹1.00"],
    [99900, "₹999.00"],
    [100000, "₹1,000.00"],
    [12345600, "₹1,23,456.00"],
    [10000000, "₹1,00,000.00"], // 1 lakh
    [1000000000, "₹1,00,00,000.00"], // 1 crore
    [123456789012, "₹1,23,45,67,890.12"],
    [-50000, "-₹500.00"], // a refund
    [-1, "-₹0.01"],
    [-0, "₹0.00"],
    [Number.MAX_SAFE_INTEGER, "₹9,00,71,99,25,47,409.91"],
  ])("formatINR(%d) = %s", (paise, text) => expect(india.formatINR(paise)).toBe(text));

  it.each([0.5, 499.99, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "100", null, undefined])("an amount that is not whole paise stops with an error: %s", (bad) => {
    expect(() => india.formatINR(bad)).toThrow(RangeError);
    expect(() => india.gstSplit(bad, 18, "27", "27")).toThrow(RangeError);
  });

  it.each([
    ["499", 49900],
    ["499.5", 49950],
    ["499.99", 49999],
    [499.99, 49999],
    [0.1 + 0.2, null], // 0.30000000000000004 is not an amount in rupees
    [" ₹ 1,23,456.50 ", 12345650],
    ["123,456.50", 12345650],
    ["Rs. 499/-", 49900],
    ["INR 20", 2000],
    ["-250", -25000],
    ["0", 0],
    ["1,50", null],
    ["12,34", null],
    ["4.999", null],
    ["1e3", null],
    ["free", null],
    ["", null],
    [null, null],
    [undefined, null],
    ["99999999999999999", null],
  ])("rupeesToPaise(%j) = %j", (text, paise) => expect(india.rupeesToPaise(text)).toBe(paise));
});

describe("addresses, phone and tax numbers", () => {
  it.each([["560001", true], ["560 001", true], [560001, true], [" 110011 ", true], ["060001", false], ["56000", false], ["5600011", false], ["56 0001", false], ["56000A", false], ["", false], [null, false]])(
    "PIN code %j: %j",
    (v, ok) => expect(india.validPincode(v)).toBe(ok),
  );
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["+91 98765-43210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["09876543210", "+919876543210"],
    [6000000000, "+916000000000"],
    ["5876543210", null],
    ["987654321", null],
    ["98765432101", null],
    ["+1 9876543210", null],
    ["9876543210 ext 2", null],
    ["", null],
    [null, null],
  ])("mobile number %j: %j", (v, normal) => {
    expect(india.normalizeIndianMobile(v)).toBe(normal);
    expect(india.validIndianMobile(v)).toBe(normal !== null);
  });
  it.each([["AAPFU0939F", true], ["aapfu0939f", true], ["ABCPE1234F", true], ["ABCDE1234F", false], ["AAPFU0000F", false], ["AAPFU939F", false], ["AAPF00939F", false], ["", false], [null, false]])("PAN %j: %j", (v, ok) =>
    expect(india.validPAN(v)).toBe(ok),
  );
  it("28 states and 8 union territories with their GST codes, found by code, name or an older name", () => {
    expect(india.INDIAN_STATES).toHaveLength(36);
    expect(india.INDIAN_STATES.filter((s: any) => s.ut)).toHaveLength(8);
    expect(new Set(india.INDIAN_STATES.map((s: any) => s.code)).size).toBe(36);
    expect(india.INDIAN_STATES.filter((s: any) => s.localTax === "UTGST").map((s: any) => s.code)).toEqual(["04", "26", "31", "35", "38"]);
    for (const s of india.INDIAN_STATES) for (const asked of [s.code, s.name, s.name.toUpperCase()]) expect(india.findIndianState(asked), asked).toBe(s);
    for (const [asked, code] of [["Maharashtra", "27"], ["Karnataka", "29"], ["Tamilnadu", "33"], ["Orissa", "21"], ["J&K", "01"], ["New Delhi", "07"], [7, "07"], ["Telangana", "36"], ["Andhra Pradesh", "37"], ["Ladakh", "38"]] as const) expect(india.findIndianState(asked)?.code, String(asked)).toBe(code);
    for (const asked of ["25", "28", "97", "0", "Texas", "", null]) expect(india.findIndianState(asked), String(asked)).toBeNull();
  });
  it.each([
    ["27AAPFU0939F1ZV", true],
    [" 27aapfu0939f1zv ", true],
    ["27AAPFU0939F1Z", false], // too short
    ["369296450896540", false], // wrong form
    ["27AAPFU0939F1AA", false], // the 14th character is not Z
    ["27AAPFU0939F1ZO", false], // wrong check character
    ["25AAPFU0939F1ZZ", false], // 25 is no longer a state code
    ["", false],
    [null, false],
  ])("GSTIN %j: %j", (v, ok) => expect(india.validGSTIN(v)).toBe(ok));
  it("one wrong character anywhere in a GSTIN is always found", () => {
    const good = "27AAPFU0939F1ZV";
    for (let i = 0; i < good.length; i++) {
      for (const c of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
        const typed = good.slice(0, i) + c + good.slice(i + 1);
        expect(india.validGSTIN(typed), typed).toBe(typed === good);
      }
    }
  });
});

describe("GST", () => {
  it("the same state: CGST + SGST, half each; another state: IGST", () => {
    expect(india.gstSplit(100000, 18, "27", "Maharashtra")).toEqual({ cgst: 9000, sgst: 9000, igst: 0 });
    expect(india.gstSplit(100000, 18, "27", "29")).toEqual({ cgst: 0, sgst: 0, igst: 18000 });
    expect(india.gstSplit(100000, 0, "27", "27")).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(india.gstSplit(100000, 0.25, "27", "29").igst).toBe(250);
  });
  it.each([
    // amount, rate, half (CGST = SGST), IGST: half a paisa or more counts as one, less is dropped
    [9999, 5, 250, 500],
    [3, 18, 0, 1],
    [5, 10, 0, 1], // 0.25 each; 0.5 together
    [10, 10, 1, 1], // 0.5 each; 1 together
    [33333, 12, 2000, 4000],
    [149, 18, 13, 27],
  ])("%d paise at %d %%: %d + %d... IGST %d", (amount, rate, half, igst) => {
    expect(india.gstSplit(amount, rate, "27", "27")).toEqual({ cgst: half, sgst: half, igst: 0 });
    expect(india.gstSplit(amount, rate, "27", "07")).toEqual({ cgst: 0, sgst: 0, igst });
  });
  it("a price that includes GST is taken apart so that the parts are exactly the price again, for every amount, rate and refund", () => {
    const next = numbers(11);
    const rates = [0, 0.25, 3, 5, 12, 18, 28, 40];
    for (let i = 1; i <= 4000; i++) {
      const price = (i < 400 ? i : 1 + next(500000000)) * (i % 7 === 0 ? -1 : 1);
      const rate = rates[i % rates.length];
      for (const buyer of ["27", "29"]) {
        const t = india.gstFromInclusive(price, rate, "27", buyer);
        expect(t.taxable + t.cgst + t.sgst + t.igst).toBe(price);
        expect(t.cgst).toBe(t.sgst);
        expect(buyer === "27" ? t.igst : t.cgst).toBe(0);
        const exact = (price * rate) / (100 + rate); // never more than one paisa away from the exact tax
        expect(Math.abs(t.cgst + t.sgst + t.igst - exact)).toBeLessThanOrEqual(1 + 1e-6);
        const tax = t.cgst + t.sgst + t.igst;
        const back = india.gstFromInclusive(-price, rate, "27", buyer); // a refund cancels its sale to the paisa
        expect(back.cgst + back.sgst + back.igst + tax).toBe(0);
      }
    }
  });
  it("exact also for very large amounts", () => {
    const big = 9007199254740991;
    expect(india.gstSplit(big, 18, "27", "29").igst).toBe(1621295865853378); // 1621295865853378.38
    const t = india.gstFromInclusive(big, 18, "27", "27");
    expect(t.taxable + t.cgst + t.sgst).toBe(big);
  });
  it("wrong states and rates stop with an error", () => {
    expect(() => india.gstSplit(100, 18, "27", "Texas")).toThrow(/buyer's state is not an Indian state/);
    expect(() => india.gstSplit(100, 18, "", "27")).toThrow(/seller's state/);
    for (const rate of [-1, 101, 18.123, NaN]) expect(() => india.gstSplit(100, rate, "27", "27"), String(rate)).toThrow(/GST rate/);
  });
});

describe("Indian time", () => {
  it.each([
    ["2026-12-20T15:15:00Z", "20 Dec 2026, 8:45 PM"],
    ["2026-12-19T18:30:00Z", "20 Dec 2026, 12:00 AM"],
    ["2026-12-20T06:30:00Z", "20 Dec 2026, 12:00 PM"],
    ["2026-12-31T18:30:00Z", "1 Jan 2027, 12:00 AM"],
    ["2026-02-28T20:00:00+05:30", "28 Feb 2026, 8:00 PM"],
  ])("%s is %s", (iso, text) => {
    expect(india.toIST(iso)).toBe(text);
    expect(india.toIST(new Date(iso), "date") + ", " + india.toIST(new Date(iso).getTime(), "time")).toBe(text);
  });
  it("agrees with the calendar of the computer (Asia/Kolkata), whatever its own time zone is", () => {
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });
    const next = numbers(5);
    for (let i = 0; i < 500; i++) {
      const date = new Date(Date.UTC(1950 + next(120), next(12), 1 + next(28), next(24), next(60)));
      const p = Object.fromEntries(clock.formatToParts(date).map((x) => [x.type, Number(x.value)]));
      expect(india.istParts(date)).toEqual({ year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute });
    }
  });
  it("the financial year starts on 1 April, Indian time; an unreadable date is empty on a page and an error in a calculation", () => {
    expect(india.financialYear("2026-03-31T18:29:59Z")).toBe("2025-26");
    expect(india.financialYear("2026-03-31T18:30:00Z")).toBe("2026-27");
    expect(india.financialYear("2099-12-31T00:00:00Z")).toBe("2099-00");
    expect(india.toIST("not a date")).toBe("");
    expect(() => india.financialYear("not a date")).toThrow(RangeError);
  });
});

describe("UPI link", () => {
  const base = { vpa: "myshop@okaxis", name: "My Shop", amountPaise: 49950, note: "Order 1042", ref: "1042" };
  it("has every field, with the amount in rupees and two decimals", () => {
    expect(upi.upiLink(base)).toBe("upi://pay?pa=myshop@okaxis&pn=My%20Shop&am=499.50&cu=INR&tn=Order%201042&tr=1042");
    expect(upi.upiLink({ vpa: " a.b-c_1@ybl ", name: "A", amountPaise: 5 })).toBe("upi://pay?pa=a.b-c_1@ybl&pn=A&am=0.05&cu=INR");
    expect(upi.upiLink({ ...base, amountPaise: 1000000000 })).toContain("&am=10000000.00&"); // 1 crore, without commas
  });
  it.each([
    "Amit & Sons (Pvt.) Ltd. #1",
    "100% = all? yes/no + more; a:b,c",
    "It's \"good\" * <b>!",
    "चाय और समोसा ₹",
    "Café 🙂",
    "a&am=1.00&pa=thief@ybl",
  ])("special characters arrive as they were typed and cannot change another field: %s", (text) => {
    const link = upi.upiLink({ ...base, name: text, note: text });
    expect(link).toMatch(/^upi:\/\/pay\?[A-Za-z0-9@._~%=&-]+$/);
    const fields = new URL(link).searchParams;
    expect([...fields.keys()]).toEqual(["pa", "pn", "am", "cu", "tn", "tr"]);
    expect([fields.get("pa"), fields.get("am"), fields.get("cu"), fields.get("tr")]).toEqual(["myshop@okaxis", "499.50", "INR", "1042"]);
    expect(fields.get("pn")).toBe(text.normalize("NFC"));
    expect(fields.get("tn")).toBe(text.normalize("NFC"));
  });
  it("line breaks, text-turning characters and broken emoji are dropped, long texts are cut, the reference keeps letters and digits", () => {
    const fields = new URL(upi.upiLink({ ...base, name: "My\n\u202E Shop\uD83D", note: "🙂".repeat(80), ref: "order_cm4x-12/7 " + "9".repeat(60) })).searchParams;
    expect(fields.get("pn")).toBe("My Shop");
    expect(fields.get("tn")).toBe("🙂".repeat(50));
    expect(fields.get("tr")).toBe("ordercm4x127" + "9".repeat(23));
  });
  it.each(["", "shop", "shop@", "@okaxis", "sh op@okaxis", "shop@ok axis", "shop@okaxis&am=1", "me@gmail.com", "shop@@ybl", null, undefined, 5])("not a UPI ID: %j", (vpa) => {
    expect(upi.validVPA(vpa)).toBe(false);
    expect(() => upi.upiLink({ ...base, vpa })).toThrow(/UPI ID/);
  });
  it.each(["shop@okaxis", "98765.43210@ybl", "a1@upi", "00112233@HDFC0000001.ifsc.npci"])("a UPI ID: %s", (vpa) => expect(upi.validVPA(vpa)).toBe(true));
  it("wrong amounts and a missing name stop with an error", () => {
    for (const amountPaise of [0, -100, 499.5, NaN, "100"]) expect(() => upi.upiLink({ ...base, amountPaise }), String(amountPaise)).toThrow(RangeError);
    expect(() => upi.upiLink({ ...base, name: " \n " })).toThrow(/name of the receiver/);
  });
});

// A small QR reader, written from the standard (ISO/IEC 18004), not from the pack's own code. It also checks the repair bytes of every
// block, so a code that passes here is complete, not just readable.
// size: [repair bytes per block, blocks, data bytes in each, blocks with one byte more, positions of the small marks]
const LEVEL_M: Record<number, [number, number, number, number, number[]]> = {
  1: [10, 1, 16, 0, []],
  4: [18, 2, 32, 0, [6, 26]],
  5: [24, 2, 43, 0, [6, 30]],
  6: [16, 4, 27, 0, [6, 34]],
  7: [18, 4, 31, 0, [6, 22, 38]],
  8: [22, 2, 38, 2, [6, 24, 42]],
  9: [22, 3, 36, 2, [6, 26, 46]],
  10: [26, 4, 43, 1, [6, 28, 50]],
  11: [30, 1, 50, 4, [6, 30, 54]],
  40: [28, 18, 47, 31, [6, 30, 58, 86, 114, 142, 170]],
};
function readQr(m: boolean[][]): string {
  const n = m.length;
  const version = (n - 17) / 4;
  const [repair, blocks, length, longer, marks] = LEVEL_M[version];
  const bits = (cells: [number, number][]) => cells.reduce((v, [row, col]) => v * 2 + (m[row][col] ? 1 : 0), 0);
  // format: the same 15 bits twice; error correction level and mask
  const one = bits([[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]]);
  const two = bits([...Array.from({ length: 7 }, (_, i): [number, number] => [n - 1 - i, 8]), ...Array.from({ length: 8 }, (_, i): [number, number] => [8, n - 8 + i])]);
  expect(two).toBe(one);
  const rest = (value: number, divisor: number, checkBits: number): number => {
    let v = value;
    for (let top = 31 - Math.clz32(v); top >= checkBits; top = 31 - Math.clz32(v)) v ^= divisor << (top - checkBits);
    return v;
  };
  const format = one ^ 0b101010000010010;
  expect(format >> 13).toBe(0); // level M
  expect(rest(format, 0b10100110111, 10)).toBe(0); // its check bits
  if (version > 6) {
    const from17 = Array.from({ length: 18 }, (_, i) => 17 - i);
    const size = bits(from17.map((i) => [Math.floor(i / 3), n - 11 + (i % 3)]));
    expect(bits(from17.map((i) => [n - 11 + (i % 3), Math.floor(i / 3)]))).toBe(size);
    expect(size >> 12).toBe(version);
    expect(rest(size, 0b1111100100101, 12)).toBe(0);
  }
  const mask = (format >> 10) & 7;
  const flips = (i: number, j: number): boolean =>
    [(i + j) % 2, i % 2, j % 3, (i + j) % 3, (Math.floor(i / 2) + Math.floor(j / 3)) % 2, ((i * j) % 2) + ((i * j) % 3), (((i * j) % 2) + ((i * j) % 3)) % 2, (((i + j) % 2) + ((i * j) % 3)) % 2][mask] === 0;
  const onMark = (i: number, j: number): boolean =>
    marks.some((a) => marks.some((b) => Math.abs(i - a) < 3 && Math.abs(j - b) < 3 && !(a === 6 && b === 6) && !(a === 6 && b === n - 7) && !(a === n - 7 && b === 6)));
  const noData = (i: number, j: number): boolean =>
    (i < 9 && (j < 9 || j > n - 9)) || (i > n - 9 && j < 9) || i === 6 || j === 6 || onMark(i, j) || (version > 6 && ((i < 6 && j > n - 12) || (j < 6 && i > n - 12)));
  const read: number[] = [];
  let up = true;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) {
      const i = up ? n - 1 - k : k;
      for (const j of [right, right - 1]) if (!noData(i, j)) read.push(m[i][j] !== flips(i, j) ? 1 : 0);
    }
    up = !up;
  }
  const bytes = Array.from({ length: Math.floor(read.length / 8) }, (_, i) => parseInt(read.slice(i * 8, i * 8 + 8).join(""), 2));
  expect(bytes).toHaveLength(blocks * length + longer * (length + 1) + (blocks + longer) * repair);
  const parts: number[][] = Array.from({ length: blocks + longer }, () => []);
  let at = 0;
  for (let k = 0; k <= length; k++) for (let b = 0; b < parts.length; b++) if (k < length || b >= blocks) parts[b].push(bytes[at++]);
  const data = parts.flatMap((p) => [...p]);
  for (let k = 0; k < repair; k++) for (const p of parts) p.push(bytes[at++]);
  const multiply = (a: number, b: number): number => {
    let r = 0;
    for (let x = a, y = b; y; y >>= 1, x = x & 128 ? (x << 1) ^ 0x11d : x << 1) if (y & 1) r ^= x;
    return r;
  };
  let wrong = 0;
  for (const p of parts) for (let k = 0, root = 1; k < repair; k++, root = multiply(root, 2)) if (p.reduce((sum, b) => multiply(sum, root) ^ b, 0)) wrong++;
  expect(wrong).toBe(0);
  const stream = data.map((b) => b.toString(2).padStart(8, "0")).join("");
  expect(stream.slice(0, 4)).toBe("0100"); // bytes
  const head = version < 10 ? 12 : 20;
  const count = parseInt(stream.slice(4, head), 2);
  return new TextDecoder().decode(Uint8Array.from({ length: count }, (_, i) => parseInt(stream.slice(head + i * 8, head + i * 8 + 8), 2)));
}

describe("QR code", () => {
  it("UPI links of every length, one letter and the longest possible text can be read back", () => {
    const sizes = new Set<number>();
    for (let length = 1; length <= 50; length += 7) {
      const link = upi.upiLink({ vpa: "my.shop-2026@okhdfcbank", name: "&".repeat(length), amountPaise: 49950 + length, ref: "A".repeat(length) });
      const code = qr.qrMatrix(link);
      sizes.add(code.length);
      expect(readQr(code)).toBe(link);
    }
    expect(sizes.size).toBeGreaterThan(3);
    for (const text of ["a", "चाय ₹20 🙂 " + "x".repeat(90), "x".repeat(2331)]) expect(readQr(qr.qrMatrix(text))).toBe(text);
  });
  it("uses the smallest size that fits, and refuses an empty or too long text", () => {
    expect(qr.qrMatrix("x".repeat(14))).toHaveLength(21);
    expect(qr.qrMatrix("x".repeat(15))).toHaveLength(25);
    expect(() => qr.qrMatrix("")).toThrow(/needs a text/);
    expect(() => qr.qrMatrix("x".repeat(2332))).toThrow(/too long/);
  });
  it("the reader above is not fooled: one wrong square is noticed", () => {
    const m = qr.qrMatrix("a");
    m[12][12] = !m[12][12];
    expect(() => readQr(m)).toThrow();
  });
});

describe("<UpiQr>", () => {
  const { default: UpiQr } = load("@/components/UpiQr");
  const show = (props: object): string => renderToStaticMarkup(createElement(UpiQr, { vpa: "myshop@okaxis", name: "Asha's \"Sweets\" & Co", amountPaise: 49950, note: "Order 1042", reference: "1042", ...props }));
  it("draws the same link it offers as a button, with the amount, the UPI ID and the 'not proof' text", () => {
    const html = show({});
    const link = upi.upiLink({ vpa: "myshop@okaxis", name: "Asha's \"Sweets\" & Co", amountPaise: 49950, note: "Order 1042", ref: "1042" });
    expect(html).toContain(`href="${link.replace(/&/g, "&amp;")}"`);
    // the drawn squares, read back
    const size = Number(/viewBox="0 0 (\d+) \d+"/.exec(html)![1]);
    const squares = Array.from({ length: size - 8 }, () => new Array<boolean>(size - 8).fill(false));
    for (const m of /<path d="([^"]+)" fill="#000000"/.exec(html)![1].matchAll(/M(\d+) (\d+)h(\d+)v1H\d+z/g)) {
      for (let k = 0; k < Number(m[3]); k++) squares[Number(m[2]) - 4][Number(m[1]) - 4 + k] = true;
    }
    expect(readQr(squares)).toBe(link);
    expect(html).toContain("Pay ₹499.50 with any UPI app");
    expect(html).toContain('role="img" aria-label="QR code for a UPI payment of ₹499.50 to myshop@okaxis"');
    expect(html).toContain(upi.UPI_NOT_PROOF);
    expect(html).not.toMatch(/<img|https?:/); // nothing is loaded from anywhere
  });
  it("without a name the UPI ID is shown as the receiver; without a correct UPI ID or amount there is a friendly text instead", () => {
    expect(show({ name: null })).toContain("pn=myshop%40okaxis");
    for (const props of [{ vpa: "" }, { vpa: null }, { vpa: undefined }, { vpa: "me@gmail.com" }, { amountPaise: 0 }, { amountPaise: 10.5 }]) {
      const html = show(props);
      expect(html).toContain('data-upi-qr="off"');
      expect(html).toContain("Please choose another way to pay.");
      expect(html).not.toContain("upi://");
    }
  });
});

describe("invoices", () => {
  const GSTIN = "27AAPFU0939F1ZV"; // Maharashtra
  const seller = { name: "Asha Sweets", address: "12 MG Road\nPune", state: "27", pincode: "411001", gstin: GSTIN };
  const buyer = { name: "Ravi Kumar", address: "5 Lake View", state: "29", pincode: "560001", phone: "+919876543210", email: "ravi@example.com" };
  const input = (over: object = {}): any => ({ number: "INV/26-27/000001", date: "2026-12-20T10:00:00Z", seller, buyer, items: [{ name: "Kaju katli", hsn: "1704", quantity: 2, unitPrice: 59000, gstRate: 18 }], ...over });
  const build = (over: object = {}): any => inv.buildInvoice(input(over));

  it("to another state: IGST, and the total is exactly what the customer paid", () => {
    const i = build({ charged: 118000 });
    expect(i).toMatchObject({ title: "Tax Invoice", tax: "IGST", placeOfSupply: { code: "29", name: "Karnataka" }, taxable: 100000, cgst: 0, sgst: 0, igst: 18000, total: 118000 });
    expect(i.totalInWords).toBe("Rupees One Thousand One Hundred Eighty Only");
    expect(i.warnings).toEqual([]);
  });
  it("in the same state: CGST + SGST; in a union territory without a legislature: CGST + UTGST", () => {
    expect(build({ buyer: { ...buyer, state: "Maharashtra" } })).toMatchObject({ tax: "SGST", taxable: 100000, cgst: 9000, sgst: 9000, igst: 0 });
    const chandigarh = "04AAPFU0939F1Z" + [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((c) => india.validGSTIN("04AAPFU0939F1Z" + c));
    const i = build({ seller: { ...seller, state: "04", gstin: chandigarh }, buyer: { ...buyer, state: "04" } });
    expect(i.tax).toBe("UTGST");
    expect(inv.renderInvoiceHtml(i)).toContain('<th class="n">UTGST</th>');
  });
  it("prices without GST: the tax is added on top", () => {
    expect(build({ pricesIncludeGst: false })).toMatchObject({ taxable: 118000, igst: 21240, total: 139240 });
  });
  it("any other total than the customer was charged is refused", () => {
    expect(() => build({ charged: 118001 })).toThrow(/comes to ₹1,180\.00, but the customer was charged ₹1,180\.01/);
    expect(() => build({ charged: 0 })).toThrow(/charged ₹0\.00/);
  });
  it("a seller without a GSTIN charges no GST, whatever the items say", () => {
    const i = build({ seller: { ...seller, gstin: "" } });
    expect(i).toMatchObject({ title: "Invoice", tax: "none", placeOfSupply: null, taxable: 118000, cgst: 0, sgst: 0, igst: 0, total: 118000 });
    expect(inv.renderInvoiceHtml(i)).not.toMatch(/GST|Tax|reverse charge/i);
  });
  it("only exempt items: Bill of Supply; mixed: one document for a private customer, a Tax Invoice for a business", () => {
    const exempt = { name: "Fresh milk", hsn: "0401", quantity: 1, unitPrice: 6000, gstRate: 0 };
    expect(build({ items: [exempt] })).toMatchObject({ title: "Bill of Supply", tax: "none", total: 6000 });
    expect(build({ items: [...input().items, exempt] }).title).toBe("Invoice-cum-Bill of Supply");
    expect(build({ items: [...input().items, exempt], buyer: { ...buyer, state: "", gstin: GSTIN } }).title).toBe("Tax Invoice");
  });
  it.each([
    ["the state typed in", { placeOfSupply: "Goa", delivery: { name: "", state: "Kerala" } }, "30"],
    ["the state of the customer's GSTIN, also when the goods go elsewhere", { buyer: { ...buyer, gstin: GSTIN }, delivery: { name: "Branch", state: "Kerala" } }, "27"],
    ["where the goods are delivered", { delivery: { name: "", state: "Kerala" } }, "32"],
    ["the customer's state", {}, "29"],
    ["the seller's state when nothing is known", { buyer: { name: "Walk-in customer" } }, "27"],
  ])("place of supply: %s", (_what, over, code) => expect(build(over).placeOfSupply.code).toBe(code));
  it("a coupon on the order is shared out over the items, to the paisa", () => {
    const i = build({ items: [1, 2, 3].map((n) => ({ name: "Item " + n, hsn: "1", quantity: 1, unitPrice: 3333, gstRate: 5 })), discount: 1000, charged: 8999 });
    expect(i.lines.map((l: any) => l.discount).reduce((a: number, b: number) => a + b, 0)).toBe(1000);
    expect(i.total).toBe(8999);
    expect(build({ discount: 118000 }).total).toBe(0); // a 100 % coupon
    expect(() => build({ discount: 118001 })).toThrow(/larger than the order/);
  });
  it("adds up for any order: lines, taxes and total, with odd prices, weights, discounts and rates", () => {
    const next = numbers(3);
    for (let round = 0; round < 400; round++) {
      const items = Array.from({ length: 1 + next(6) }, (_, k) => {
        const quantity = next(3) ? 1 + next(5) : (1 + next(4999)) / 1000;
        const unitPrice = next(250000);
        return { name: "Item " + k, hsn: "1", quantity, unitPrice, gstRate: [0, 0.25, 3, 5, 12, 18, 28, 40][next(8)], discount: next(2) ? 0 : next(Math.floor(quantity * unitPrice) + 1) };
      });
      const before = build({ items }).total;
      const discount = next(3) ? 0 : next(before + 1);
      const i = build({ items, discount, buyer: { ...buyer, state: next(2) ? "27" : "29" }, pricesIncludeGst: true, charged: before - discount });
      const sum = (key: string, rows = i.lines): number => rows.reduce((n: number, l: any) => n + l[key], 0);
      for (const key of ["taxable", "cgst", "sgst", "igst", "total"]) expect(sum(key), key).toBe(i[key]);
      for (const key of ["taxable", "cgst", "sgst", "igst"]) expect(sum(key, i.taxByRate), key).toBe(i[key]);
      expect(i.taxable + i.cgst + i.sgst + i.igst).toBe(i.total);
      expect(i.cgst).toBe(i.sgst);
      expect(Math.min(...i.lines.flatMap((l: any) => [l.taxable, l.cgst, l.igst, l.total]))).toBeGreaterThanOrEqual(0);
    }
  });
  it.each([
    ["no items", { items: [] }, /at least one item/],
    ["a wrong GSTIN", { seller: { ...seller, gstin: "27AAPFU0939F1ZO" } }, /GSTIN of the seller is not valid/],
    ["no customer name", { buyer: { name: " " } }, /name of the buyer/],
    ["a number that is too long", { number: "INVOICE/2026-27/0001" }, /at most 16/],
    ["a price in rupees", { items: [{ name: "x", quantity: 1, unitPrice: 499.99 }] }, /whole number of paise/],
    ["a quantity of 0", { items: [{ name: "x", quantity: 0, unitPrice: 100 }] }, /quantity must be above 0/],
    ["an unknown state", { placeOfSupply: "Texas" }, /not an Indian state/],
    ["a discount above the price", { items: [{ name: "x", quantity: 1, unitPrice: 100, discount: 101 }] }, /price or the discount is wrong/],
    ["a wrong date", { date: "yesterday" }, /valid date/],
  ])("refused: %s", (_what, over, message) => expect(() => build(over)).toThrow(message));
  it("the seller comes from the site settings the owner entered", () => {
    const settings = { "site.name": "Asha Sweets", "business.legalName": "Asha Sweets LLP", "business.address": "12 MG Road\nPune", "business.state": "Maharashtra", "business.gstin": " 27aapfu0939f1zv ", "contact.phone": "+912012345678", "contact.email": "hello@example.com" };
    const i = build({ seller: inv.invoiceSeller(settings) });
    expect(i.seller).toEqual({ name: "Asha Sweets LLP", address: "12 MG Road\nPune", state: "Maharashtra", pincode: "", gstin: "27AAPFU0939F1ZV", phone: "+912012345678", email: "hello@example.com" });
    expect(inv.invoiceSeller({ "site.name": "Asha Sweets", "contact.address": "Pune" })).toMatchObject({ name: "Asha Sweets", address: "Pune", gstin: "" });
    expect(() => build({ seller: inv.invoiceSeller({}) })).toThrow(/name of the seller/); // nothing entered yet: no invoice instead of a nameless one
  });
  it("tells the owner what a tax officer may miss", () => {
    const i = build({ seller: { ...seller, address: "" }, buyer: { name: "Ravi" }, items: [{ name: "Sofa", quantity: 1, unitPrice: 9000000, gstRate: 18 }] });
    expect(i.warnings).toEqual(["HSN/SAC code missing: Sofa", "The seller's address is missing.", "From ₹50,000 on, the customer's address and state must be on the invoice."]);
    expect(build({ items: [{ name: "Milk", hsn: "0401", quantity: 1, unitPrice: 6000 }] }).warnings).toEqual(["No item has a GST rate: that is only right for exempt goods and services."]);
    // on the screen of the owner, never for the customer and never on paper
    expect(inv.renderInvoiceHtml(i)).not.toContain("HSN/SAC code missing");
    const owner = inv.renderInvoiceHtml(i, { owner: true });
    expect(owner).toMatch(/<div class="bar hint">.*HSN\/SAC code missing: Sofa.*<main>/);
    expect(owner).toMatch(/@media print\{[^}]*\}\.bar\{display:none\}/);
    expect(inv.renderInvoiceHtml(build(), { owner: true })).not.toContain("Only you see this");
  });

  it("the page has everything rule 46 asks for, one heading, and a button to print or save as PDF", () => {
    const html = inv.renderInvoiceHtml(build({ payment: "Paid online on 20 Dec 2026", delivery: { name: "Ravi's brother", address: "9 Beach Road", state: "Kerala" } }));
    const parts = [
      "Tax Invoice", "ORIGINAL FOR RECIPIENT", "INV/26-27/000001", "20 Dec 2026", "Asha Sweets", "12 MG Road<br>Pune", "Maharashtra - 411001 (state code 27)", "GSTIN: " + GSTIN,
      "Ravi Kumar", "Karnataka - 560001", "Delivered to", "Ravi's brother", "9 Beach Road", "Place of supply: Kerala (32)", "Tax payable on reverse charge: No", "HSN/SAC: 1704",
      "Price (incl. GST)", "Taxable value", "18%", "₹1,000.00", "₹180.00", "₹1,180.00", "Rupees One Thousand One Hundred Eighty Only", "Paid online on 20 Dec 2026",
      "Authorised signatory", "Print / Save as PDF", "window.print()",
    ];
    for (const part of parts) expect(html, part).toContain(part.replace(/'/g, "&#39;"));
    expect(html.match(/<h1>/g)).toHaveLength(1);
    expect(html).toMatch(/^<!doctype html><html lang="en">/);
    expect(html).not.toMatch(/https?:\/\/|<script|<img|<link|url\(|@import|undefined|null|NaN/);
    expect(inv.INVOICE_HEADERS).toMatchObject({ "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" });
  });
  it("every value is printed as text: <script> in a product name, a customer name or a note never runs", () => {
    const evil = `<script>alert("x")</script><img src=x onerror='alert(1)'>&amp;`;
    const bad = { name: evil, address: evil, state: "29", pincode: evil, phone: evil, email: evil };
    const html = inv.renderInvoiceHtml(
      build({
        seller: { ...seller, name: evil, address: evil, phone: evil, email: evil },
        buyer: bad,
        delivery: { ...bad, state: evil },
        items: [{ name: evil, hsn: evil, quantity: 1, unit: evil, unitPrice: 100, gstRate: 5 }, { name: evil + "2", quantity: 1, unitPrice: 100 }],
        placeOfSupply: "29",
        payment: evil,
        notes: evil,
      }),
      { owner: true },
    );
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&lt;img src=x onerror=&#39;alert(1)&#39;&gt;&amp;amp;");
    expect(html).not.toMatch(/<script|<img/i);
    expect(html.replace(' onclick="window.print()"', "")).not.toMatch(/<[^>]*\son\w+\s*=/i);
  });
  it("a saved invoice (JSON) prints the same page again", () => {
    const i = build();
    expect(inv.renderInvoiceHtml(JSON.parse(JSON.stringify(i)))).toBe(inv.renderInvoiceHtml(i));
  });

  it.each([
    [0, "Rupees Zero Only"],
    [100, "Rupees One Only"],
    [50, "Fifty Paise Only"],
    [12345650, "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Fifty Paise Only"],
    [1000000000, "Rupees One Crore Only"],
    [1234567890100, "Rupees One Thousand Two Hundred Thirty Four Crore Fifty Six Lakh Seventy Eight Thousand Nine Hundred One Only"],
    [1900, "Rupees Nineteen Only"],
    [2100, "Rupees Twenty One Only"],
    [10001, "Rupees One Hundred and One Paise Only"],
    [-50000, "Minus Rupees Five Hundred Only"],
  ])("amount in words: %d", (paise, words) => expect(inv.amountInWords(paise)).toBe(words));
  it("invoice numbers: at most 16 characters, a new series every financial year", () => {
    expect(inv.invoiceNumber({ sequence: 123, date: "2026-12-20" })).toBe("INV/26-27/000123");
    expect(inv.invoiceNumber({ sequence: 1, date: "2027-03-31T18:30:00Z" })).toBe("INV/27-28/000001");
    expect(inv.invoiceNumber({ sequence: 12345, date: "2026-12-20", prefix: "PUNE" })).toBe("PUNE/26-27/12345");
    for (const n of [1, 999999]) expect(inv.validInvoiceNumber(inv.invoiceNumber({ sequence: n, date: "2026-12-20" }))).toBe(true);
    expect(() => inv.invoiceNumber({ sequence: 1000000, date: "2026-12-20" })).toThrow(/longer than 16/);
    expect(() => inv.invoiceNumber({ sequence: 0, date: "2026-12-20" })).toThrow(/1 or more/);
    expect(() => inv.invoiceNumber({ sequence: 1, date: "2026-12-20", prefix: "A/B" })).toThrow(/prefix/);
  });
});

describe("issueInvoice: every order gets one number, without gaps", () => {
  // The two tables in memory. A transaction that fails leaves no trace, like in PostgreSQL.
  type Row = { number: string; reference: string; userId: string | null; data: string };
  type State = { counters: Map<string, number>; rows: Row[] };
  function fakeDb() {
    let state: State = { counters: new Map(), rows: [] };
    const tables = (s: State) => ({
      invoice: {
        findUnique: async ({ where }: any) => s.rows.find((r) => r.reference === where.reference) ?? null,
        create: async ({ data }: any) => {
          if (typeof data.data !== "string") throw new Error("the data column holds text, not " + typeof data.data); // like SQL Server and SQLite
          if (s.rows.some((r) => r.reference === data.reference || r.number === data.number)) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          s.rows.push({ ...data });
        },
      },
      invoiceCounter: {
        upsert: async ({ where }: any) => {
          s.counters.set(where.series, (s.counters.get(where.series) ?? 0) + 1);
          return { series: where.series, last: s.counters.get(where.series) };
        },
      },
    });
    let queue: Promise<unknown> = Promise.resolve();
    return {
      rows: () => state.rows,
      get invoice() {
        return tables(state).invoice;
      },
      $transaction: (work: any) => {
        const run = queue.then(async () => {
          const copy: State = { counters: new Map(state.counters), rows: [...state.rows] };
          const result = await work(tables(copy));
          state = copy;
          return result;
        });
        queue = run.catch(() => undefined);
        return run;
      },
    };
  }
  const make = (number: string, date: Date) => inv.buildInvoice({ number, date, seller: { name: "Asha Sweets" }, buyer: { name: "Ravi" }, items: [{ name: "Ladoo", quantity: 1, unitPrice: 5000 }], charged: 5000 });
  const fail = (message: string) => () => {
    throw new RangeError(message);
  };
  const date = new Date("2026-12-20T10:00:00Z");

  it("one after the other; asking again gives the saved invoice, not a new number", async () => {
    const db = fakeDb();
    const a = await inv.issueInvoice(db, { reference: "order:a", userId: "u1" }, make, { date });
    const b = await inv.issueInvoice(db, { reference: "order:b" }, make, { date });
    expect([a.number, b.number]).toEqual(["INV/26-27/000001", "INV/26-27/000002"]);
    expect(await inv.issueInvoice(db, { reference: "order:a", userId: "u1" }, fail("must not be made again"), { date })).toEqual(a);
    expect(db.rows().map((r) => [r.number, r.reference, r.userId])).toEqual([["INV/26-27/000001", "order:a", "u1"], ["INV/26-27/000002", "order:b", null]]);
  });
  it("ten clicks at the same moment: one invoice; ten orders at the same moment: ten numbers without a gap", async () => {
    const db = fakeDb();
    const same = await Promise.all(Array.from({ length: 10 }, () => inv.issueInvoice(db, { reference: "order:x" }, make, { date })));
    expect(new Set(same.map((i: any) => i.number))).toEqual(new Set(["INV/26-27/000001"]));
    await Promise.all(Array.from({ length: 10 }, (_, k) => inv.issueInvoice(db, { reference: "order:" + k }, make, { date })));
    expect(db.rows().map((r) => r.number).sort()).toEqual(Array.from({ length: 11 }, (_, k) => "INV/26-27/" + String(k + 1).padStart(6, "0")));
  });
  it("an invoice that cannot be made uses up no number, and the error is not hidden", async () => {
    const db = fakeDb();
    await expect(inv.issueInvoice(db, { reference: "order:a" }, fail("wrong GSTIN"), { date })).rejects.toThrow("wrong GSTIN");
    await expect(inv.issueInvoice(db, { reference: "order:a" }, () => make("INV/26-27/000099", date), { date })).rejects.toThrow(/must use the number it was given/);
    expect((await inv.issueInvoice(db, { reference: "order:b" }, make, { date })).number).toBe("INV/26-27/000001");
  });
  it("the invoice is saved as text, which every database can keep, and comes back the same", async () => {
    const db = fakeDb();
    const a = await inv.issueInvoice(db, { reference: "order:a" }, make, { date });
    expect(JSON.parse(db.rows()[0].data)).toEqual(a);
    expect(await inv.issueInvoice(db, { reference: "order:a" }, fail("must not be made again"), { date })).toEqual(a);
  });
  // a database that answers "someone else was writing at the same moment, try again" (Prisma P2034) for the first transactions
  function flakyDb(failures: { code?: string }[]) {
    const db = fakeDb();
    const real = db.$transaction;
    let tries = 0;
    db.$transaction = (work: any) => {
      tries++;
      const f = failures.shift();
      return f ? Promise.reject(Object.assign(new Error("planted"), f)) : real(work);
    };
    return { db, tries: () => tries };
  }
  it("the database says 'try again' (P2034) twice, then it works: the invoice gets number 1, nothing is lost", async () => {
    const busy = flakyDb([{ code: "P2034" }, { code: "P2034" }]);
    const invoice = await inv.issueInvoice(busy.db, { reference: "order:a" }, make, { date });
    expect(invoice.number).toBe("INV/26-27/000001");
    expect(busy.tries()).toBe(3);
    expect(busy.db.rows().map((r) => r.number)).toEqual(["INV/26-27/000001"]);
  });
  it("the database keeps saying 'try again': the error comes through after 6 tries", async () => {
    const always = flakyDb(Array.from({ length: 10 }, () => ({ code: "P2034" })));
    await expect(inv.issueInvoice(always.db, { reference: "order:a" }, make, { date })).rejects.toMatchObject({ code: "P2034", message: "planted" });
    expect(always.tries()).toBe(6);
    expect(always.db.rows()).toEqual([]);
  });
  it("a key taken at the same moment (P2002) and a locked SQLite file (P1008) are tried again too; any other error comes out at once", async () => {
    for (const code of ["P2002", "P1008"]) {
      const taken = flakyDb([{ code }]);
      expect((await inv.issueInvoice(taken.db, { reference: "order:a" }, make, { date })).number, code).toBe("INV/26-27/000001");
      expect(taken.tries(), code).toBe(2);
    }
    for (const f of [{ code: "P2003" }, {}]) {
      const other = flakyDb([f]);
      await expect(inv.issueInvoice(other.db, { reference: "order:a" }, make, { date })).rejects.toThrow("planted");
      expect(other.tries()).toBe(1);
    }
  });
  it("a new financial year starts again at 1", async () => {
    const db = fakeDb();
    await inv.issueInvoice(db, { reference: "order:a" }, make, { date: new Date("2027-03-31T18:29:00Z") });
    expect((await inv.issueInvoice(db, { reference: "order:b" }, make, { date: new Date("2027-03-31T18:31:00Z") })).number).toBe("INV/27-28/000001");
  });
});

describe("DPDP privacy notice and consent", () => {
  const purposes = [
    { purpose: "deliver your orders", data: ["name", "delivery address", "mobile number"], keep: "8 years, as the tax law asks" },
    { purpose: "send me offers", data: ["e-mail address"], optional: true },
  ];
  const info = {
    siteName: "Asha Sweets",
    business: { name: "Asha Sweets LLP", email: "hello@example.com", address: "12 MG Road, Pune" },
    grievanceOfficer: { name: "Meera Shah", email: "privacy@example.com", phone: "+912012345678" },
    purposes,
    sharedWith: [{ who: "Razorpay", why: "to take payments" }],
    withdrawUrl: "/account/privacy",
    updated: "2026-12-20",
  };
  const all = (n: any): string => n.sections.flatMap((s: any) => [s.heading, ...s.text, ...(s.list ?? [])]).join("\n");
  it("says what the Act asks for: who, which data, why, who gets it, withdrawal, rights, grievance officer, the Board", () => {
    const notice = dpdp.dpdpNotice(info);
    expect(notice).toMatchObject({ title: "Privacy notice of Asha Sweets", updated: "20 Dec 2026", missing: [] });
    const text = all(notice);
    const parts = [
      "Digital Personal Data Protection Act, 2023", "Data Fiduciary", "Asha Sweets LLP, 12 MG Road, Pune, hello@example.com",
      "To deliver your orders: name, delivery address and mobile number. Kept: 8 years, as the tax law asks.", "you can say no and still use the site", "Razorpay: to take payments.",
      "withdraw your consent at any time, as easily as you gave it: /account/privacy", "Grievance officer: Meera Shah, privacy@example.com, +912012345678", "within 30 days",
      "Data Protection Board of India", "to delete it", "18 or older",
    ];
    for (const part of parts) expect(text, part).toContain(part);
    expect(text).not.toMatch(/undefined|null|NaN/);
  });
  it("what the owner has not entered is listed for the owner, and visitors never see a gap", () => {
    const empty = dpdp.dpdpNotice({ siteName: "Asha Sweets", business: { name: "", email: "" }, grievanceOfficer: { name: "", email: "" }, purposes: [], withdrawUrl: "", updated: "2026-12-20" });
    expect(empty.missing).toHaveLength(8);
    expect(all(empty)).not.toMatch(/undefined|null|: \.|, ,/);
    expect(all(dpdp.dpdpNotice({ ...info, grievanceOfficer: { name: "", email: "" } }))).toContain("Grievance officer: Asha Sweets LLP");
  });
  it("takes the contact data from the site settings, and lists for the owner what is still missing", () => {
    const settings = {
      "site.name": "Asha Sweets", "business.legalName": "Asha Sweets LLP", "business.address": "12 MG Road, Pune", "contact.email": "hello@example.com",
      "privacy.officerName": "Meera Shah", "privacy.officerEmail": "privacy@example.com",
    };
    const own = { purposes, sharedWith: info.sharedWith, updated: "2026-12-20" };
    const text = all(dpdp.dpdpNotice(dpdp.dpdpInfo(settings, own)));
    expect(text).toBe(all(dpdp.dpdpNotice({ ...info, grievanceOfficer: { name: "Meera Shah", email: "privacy@example.com" } })));
    expect(dpdp.dpdpMissing(settings)).toEqual([]);
    expect(dpdp.dpdpMissing({ ...settings, "business.address": " ", "privacy.officerEmail": undefined })).toEqual(["address of the business", "e-mail address of the grievance officer"]);
    expect(dpdp.dpdpMissing({})).toHaveLength(5);
    // the address visitors already see on the contact page is good enough; a page for withdrawing consent can have another address
    expect(dpdp.dpdpMissing({ ...settings, "business.address": "", "contact.address": "5 Park Street, Kolkata" })).toEqual([]);
    expect(dpdp.dpdpInfo({}, { ...own, withdrawUrl: "/my-data" })).toMatchObject({ withdrawUrl: "/my-data", siteName: "" });
    expect(all(dpdp.dpdpNotice(dpdp.dpdpInfo({}, own)))).not.toMatch(/undefined|null|: \.|, ,/);
  });
  it("answers within 90 days at most; children only with a parent; other languages are named", () => {
    expect(all(dpdp.dpdpNotice({ ...info, answerWithinDays: 365 }))).toContain("within 90 days");
    expect(all(dpdp.dpdpNotice({ ...info, children: "with-parent" }))).toContain("only after a parent or guardian has agreed");
    expect(all(dpdp.dpdpNotice({ ...info, languages: ["Hindi", "Marathi"] }))).toContain("in English, Hindi and Marathi.");
  });
  it("asks for consent to one purpose at a time, and gives a record to keep", () => {
    const c = dpdp.dpdpConsent(info, purposes[1]);
    expect(c.label).toBe("I agree that Asha Sweets LLP uses my e-mail address to send me offers.");
    expect(c.details).toBe("This is optional. You can withdraw this at any time, as easily as you give it: /account/privacy. Questions: privacy@example.com. More in the privacy notice.");
    expect(c.record).toBe(`${c.label} ${c.details} (privacy notice of 20 Dec 2026)`);
    expect(() => dpdp.dpdpConsent(info, { purpose: "be nice", data: [] })).toThrow(/purpose and the data/);
  });
  it("is marked as a template, not legal advice, for the owner", () => {
    expect(dpdp.DPDP_OWNER_NOTE).toMatch(/starting template, not legal advice/);
    expect(PACK.get("app/privacy/dpdp.ts")).toMatch(/STARTING TEMPLATE, NOT LEGAL ADVICE/);
    expect(PACK.get("lib/invoice.ts")).toMatch(/not tax advice/);
  });
});

describe("the files compile", () => {
  let dir = "";
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-india-"));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  // A page and a route that use the pack the way INDIA_RULES tells the agents to.
  const SITE: Record<string, string> = {
    "app/orders/[id]/page.tsx": `"use client";
import UpiQr from "@/components/UpiQr";
import Field, { Select } from "@/components/ui/Field";
import { INDIAN_STATES, formatINR, normalizeIndianMobile, rupeesToPaise, toIST, validGSTIN, validIndianMobile, validPincode } from "@/lib/india";
import { validVPA } from "@/lib/upi";
import { dpdpConsent, dpdpInfo, dpdpMissing, dpdpNotice, DPDP_OWNER_NOTE, type DpdpPurpose } from "@/app/privacy/dpdp";
const order = { id: "cm4x", total: 49950, createdAt: "2026-12-20T10:00:00Z" };
const settings: Record<string, string> = {};
const purposes: DpdpPurpose[] = [{ purpose: "deliver your orders", data: ["name", "address"], keep: "one year", optional: false }];
const info = dpdpInfo(settings, { purposes, sharedWith: [{ who: "Delivery companies", why: "to bring your order" }], updated: "2026-12-20" });
export default function OrderPage() {
  const ok: boolean = validPincode("560001") && validIndianMobile("9876543210") && validGSTIN("") && validVPA(settings["payment.upiId"]);
  const price: number | null = rupeesToPaise("499");
  const mobile: string | null = normalizeIndianMobile("9876543210");
  return (
    <main>
      <h1>Your order</h1>
      <p>{formatINR(order.total)} {toIST(order.createdAt, "date")} {String(ok)} {price} {mobile} {DPDP_OWNER_NOTE} {dpdpMissing(settings).join(", ")}</p>
      <Field label="State"><Select>{INDIAN_STATES.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</Select></Field>
      <UpiQr vpa={settings["payment.upiId"]} name={settings["business.legalName"] || settings["site.name"]} amountPaise={order.total} note={"Order " + order.id.slice(-6)} reference={order.id} />
      {dpdpNotice(info).sections.map((s) => <section key={s.heading}><h2>{s.heading}</h2>{s.text.map((t) => <p key={t}>{t}</p>)}{s.list ? <ul>{s.list.map((t) => <li key={t}>{t}</li>)}</ul> : null}</section>)}
      <label><input type="checkbox" /> {dpdpConsent(info, purposes[0]).label}</label>
    </main>
  );
}
`,
    "app/api/orders/[id]/invoice/route.ts": `import { buildInvoice, INVOICE_HEADERS, invoiceSeller, issueInvoice, renderInvoiceHtml } from "@/lib/invoice";
declare const db: { order: { findFirst(q: object): Promise<{ id: string; userId: string; total: number; name: string } | null> } };
export async function GET() {
  const order = await db.order.findFirst({});
  if (!order) return new Response("Not found", { status: 404 });
  const invoice = await issueInvoice(db, { reference: "order:" + order.id, userId: order.userId }, (number, date) =>
    buildInvoice({ number, date, seller: invoiceSeller({ "site.name": "S" }), buyer: { name: order.name, address: "", state: "29", pincode: "", gstin: null, phone: null, email: null }, items: [{ name: "A", hsn: null, quantity: 1, unitPrice: order.total, gstRate: 18 }], charged: order.total }));
  return new Response(renderInvoiceHtml(invoice, { owner: true }), { headers: INVOICE_HEADERS });
}
`,
  };

  it("with the settings of a generated website and stricter ones, also where a page and a route use them; a mistake is found", () => {
    expect(Object.entries(SITE).flatMap(([p, content]) => a11yFindingsOf({ path: p, content }))).toEqual([]);
    for (const [p, content] of [...PACK, ...Object.entries(SITE), ["components/ui/Field.tsx", BLOCK_SOURCES.design["components/ui/Field.tsx"]]]) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), content);
    }
    const root = dir.split(path.sep).join("/");
    const types = path.resolve("node_modules/@types/react").split(path.sep).join("/");
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2017,
      lib: ["lib.dom.d.ts", "lib.dom.iterable.d.ts", "lib.esnext.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      esModuleInterop: true,
      isolatedModules: true,
      resolveJsonModule: true,
      jsx: ts.JsxEmit.Preserve,
      types: [],
      noUnusedLocals: true,
      noUnusedParameters: true,
      noImplicitReturns: true,
      noFallthroughCasesInSwitch: true,
      paths: { "@/*": [root + "/*"], react: [types], "react/*": [types + "/*"] },
    };
    const names = [...PACK.keys(), ...Object.keys(SITE)].map((p) => root + "/" + p);
    const problems = (program: ts.Program) => ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? path.basename(d.file.fileName) : ""}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
    const program = ts.createProgram(names, options);
    expect(problems(program)).toEqual([]);

    fs.writeFileSync(path.join(dir, "lib/upi.ts"), PACK.get("lib/upi.ts")! + "\nexport const wrong: number = validVPA(1);\n");
    expect(problems(ts.createProgram(names, options, undefined, program)).join()).toMatch(/upi\.ts: Type 'boolean' is not assignable to type 'number'/);
  }, 120_000);
});
