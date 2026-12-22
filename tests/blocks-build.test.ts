// Slow integration test (needs network, ~2-3 minutes): a generated project with EVERY integration block, used the way the agents are
// told to use them, must really install, type-check against the generated site's exact Next.js / React / Prisma versions, and build.
// Off by default; CI runs it next to tests/scaffold-build.test.ts:   SMOKE_BUILD=1 npx vitest run tests/blocks-build.test.ts
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assembleProject } from "@/lib/project";
import { applyQualityBackend, applyQualityFrontend } from "@/lib/quality";
import { applyBlockFiles, applyBlockSchema, BLOCKS } from "@/lib/blocks";
import { applyDesign } from "@/lib/design";
import { a11yFindings, pageWeights } from "@/lib/build/audit";
import { convertProject, DB_ENGINES } from "@/lib/db-engines";

let projectFiles: { path: string; content: string }[] = [];

const enabled = process.env.SMOKE_BUILD === "1";
const dir = path.join(os.tmpdir(), `buildcore-blocks-${process.pid}`);
const env = { ...process.env, DATABASE_URL: "postgresql://u:p@localhost:5432/smoke", SESSION_SECRET: "smoke-smoke-smoke-smoke-smoke-smoke-1234", NEXT_TELEMETRY_DISABLED: "1" };
const sh = (cmd: string) => execSync(cmd, { cwd: dir, env, stdio: "pipe", encoding: "utf8" });

// Pages and routes written the way the block rules tell the agents to (lib/blocks/catalog.ts).
const FRONTEND = `=== FILE: app/page.tsx ===
"use client";
import { useState } from "react";
import { ButtonLink } from "@/components/ui/Button";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Badge from "@/components/ui/Badge";
import Alert from "@/components/ui/Alert";
import Modal from "@/components/ui/Modal";
import Field, { Input, Select, Textarea } from "@/components/ui/Field";
import { Container, PageHeader, Section } from "@/components/ui/Layout";
import { EmptyState, Skeleton, Spinner } from "@/components/ui/States";
import SmartImage from "@/components/ui/SmartImage";
export default function Home() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  return (
    <main>
      <PageHeader title="Chai Shop" subtitle="Fresh chai, every day" back={{ href: "/", label: "Home" }} actions={<ButtonLink href="/contact" variant="outline">Visit us</ButtonLink>} />
      <Section tone="surface"><Container className="grid gap-6 sm:grid-cols-2">
        <SmartImage slot="hero" alt="Chai in clay cups" className="aspect-[16/9] w-full" priority />
        <Card><Badge tone="success">Open now</Badge><Alert tone="info" title="Today">Masala chai is 10% off.</Alert>
          <Field label="Email" hint="We never share it"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Size"><Select defaultValue="m"><option value="m">Medium</option></Select></Field>
          <Field label="Note"><Textarea /></Field>
          <Button onClick={() => setOpen(true)} className="bg-primary/90 border-primary/30">Order</Button></Card>
        {[1, 2].map((i) => <SmartImage key={i} slot={i === 1 ? "gallery1" : "gallery2"} alt="Tea" />)}
        <EmptyState title="No orders yet" action={<ButtonLink href="/">Shop</ButtonLink>} /><Spinner /><Skeleton />
      </Container></Section>
      <Modal open={open} onClose={() => setOpen(false)} title="Confirm order" footer={<Button variant="danger" onClick={() => setOpen(false)}>Cancel</Button>}>Sure?</Modal>
    </main>
  );
}

=== FILE: components/Navbar.tsx ===
"use client";
import Link from "next/link";
import NotificationBell from "@/components/NotificationBell";
export default function Navbar() {
  return <nav className="flex items-center gap-4 p-4"><Link href="/">Home</Link><Link href="/contact">Contact</Link><NotificationBell /></nav>;
}

=== FILE: app/login/page.tsx ===
"use client";
import AuthShell from "@/components/AuthShell";
import GoogleButton from "@/components/GoogleButton";
export default function Login() { return <AuthShell><GoogleButton next="/orders" /><p>or</p></AuthShell>; }

=== FILE: app/contact/page.tsx ===
"use client";
import { useEffect, useState } from "react";
import PlaceMap from "@/components/PlaceMap";
export default function Contact() {
  const [s, setS] = useState<Record<string, string>>({});
  useEffect(() => { fetch("/api/settings").then((r) => r.json()).then((d) => setS(d.settings ?? {})).catch(() => {}); }, []);
  return <main><PlaceMap address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} label={s["site.name"]} /></main>;
}

=== FILE: app/visit/page.tsx ===
"use client";
import { useEffect, useState } from "react";
import OpenNow from "@/components/OpenNow";
import HoursTable from "@/components/HoursTable";
import ContactBar from "@/components/ContactBar";
import BusinessJsonLd from "@/components/BusinessJsonLd";
import HoursEditor from "@/components/admin/HoursEditor";
import { BUSINESS_TYPES, telUrl, whatsappUrl } from "@/lib/local-business";
export default function Visit() {
  const [s, setS] = useState<Record<string, string>>({});
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => { fetch("/api/settings").then((r) => r.json()).then((d) => setS(d.settings ?? {})).catch(() => {}); }, []);
  const chat = whatsappUrl(s["contact.whatsapp"] || s["contact.phone"], "Hi, I found you on your website.");
  return (
    <main>
      <OpenNow hours={s["business.hours"]} />
      {chat && <a href={chat} target="_blank" rel="noopener noreferrer">Chat on WhatsApp</a>}
      {telUrl(s["contact.phone"]) && <a href={telUrl(s["contact.phone"])}>Call now</a>}
      <HoursTable hours={s["business.hours"]} />
      <BusinessJsonLd name={s["site.name"]} type={s["business.type"]} phone={s["contact.phone"]} address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} hours={s["business.hours"]} priceRange={s["business.priceRange"]} image={s["hero.image"]} url={process.env.NEXT_PUBLIC_APP_URL} />
      <label htmlFor="btype">Kind of business</label><select id="btype" value={form["business.type"] ?? "LocalBusiness"} onChange={(e) => setForm({ ...form, "business.type": e.target.value })}>{BUSINESS_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
      <HoursEditor value={form["business.hours"] ?? ""} onChange={(v) => setForm({ ...form, "business.hours": v })} />
      <ContactBar phone={s["contact.phone"]} whatsapp={s["contact.whatsapp"]} address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} />
    </main>
  );
}

=== FILE: app/orders/[id]/page.tsx ===
"use client";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import PayButton from "@/components/PayButton";
import { confirmPaymentFromUrl, type PaymentStart } from "@/lib/pay-client";
export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const [status, setStatus] = useState("PENDING");
  const [payment, setPayment] = useState<PaymentStart | null>(null);
  const reload = useCallback(() => { fetch("/api/orders/" + id, { credentials: "include" }).then((r) => r.json()).then((d) => setStatus(d.order?.status ?? "PENDING")).catch(() => {}); }, [id]);
  useEffect(() => { confirmPaymentFromUrl().then(reload); }, [reload]);
  const pay = async () => { const r = await fetch("/api/orders/" + id + "/pay", { method: "POST", credentials: "include" }); setPayment((await r.json()).payment ?? null); };
  return <main><p>{status}</p>{status === "PENDING" && (payment ? <PayButton payment={payment} onPaid={reload} /> : <button type="button" onClick={pay}>Pay now</button>)}</main>;
}

=== FILE: app/documents/page.tsx ===
"use client";
import { useState } from "react";
import FileUpload from "@/components/FileUpload";
export default function Documents() {
  const [fileId, setFileId] = useState("");
  return <main><FileUpload label="Upload your GST certificate" onUploaded={(f) => setFileId(f.id)} />{fileId && <a href={"/api/files/" + fileId} target="_blank" rel="noopener noreferrer">Open</a>}</main>;
}
`;

const BACKEND = `=== FILE: app/api/orders/[id]/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  const { id } = await params;
  const order = await db.order.findFirst({ where: { id, userId: user.id } });
  return order ? NextResponse.json({ order }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}

=== FILE: app/api/orders/[id]/pay/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
import { clientIp, rateLimit, tooMany } from "@/lib/security";
import { siteOrigin, startPayment } from "@/lib/payments";
import { notify } from "@/lib/notify";
import { sendTemplate } from "@/lib/email-templates";
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  const rl = rateLimit("pay:" + clientIp(req), 20, 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const { id } = await params;
  const order = await db.order.findFirst({ where: { id, userId: user.id } });
  if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (order.status !== "PENDING") return NextResponse.json({ error: "Already paid" }, { status: 409 });
  const payment = await startPayment({ reference: "order:" + order.id, amount: order.total, currency: "INR", description: "Order " + order.id, userId: user.id, customer: { name: user.name, email: user.email }, origin: siteOrigin(req), returnPath: "/orders/" + order.id });
  await notify(user.id, { type: "order", title: "Payment started", body: "Order " + order.id, link: "/orders/" + order.id });
  await sendTemplate(user.email, "order-confirmation", { name: user.name, orderId: order.id, link: siteOrigin(req) + "/orders/" + order.id });
  return NextResponse.json({ payment });
}

=== FILE: app/api/products/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
// database-specific options on purpose: lib/db-engines.ts must convert them for the other databases
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const products = await db.product.findMany({ where: { active: true, OR: [{ name: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }] }, orderBy: { createdAt: "desc" }, take: 50 });
  const admins = await db.user.count({ where: { role: "ADMIN" } });
  return NextResponse.json({ products, admins });
}
export async function POST() {
  await db.tag.createMany({ data: [{ name: "new" }, { name: "sale" }], skipDuplicates: true });
  return NextResponse.json({ ok: true });
}

=== FILE: app/api/settings/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
export async function GET() {
  const rows = await db.siteSetting.findMany();
  return NextResponse.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
}
`;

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
  role         Role      @default(USER)
  blockedAt    DateTime?
  createdAt    DateTime  @default(now())
}

enum Role {
  USER
  ADMIN
}

model Product {
  id          String   @id @default(cuid())
  name        String
  description String   @db.Text
  attributes  Json?
  active      Boolean  @default(true)
  createdAt   DateTime @default(now())

  @@index([active, createdAt])
}

model Tag {
  id   String @id @default(cuid())
  name String @unique
}

model Order {
  id        String   @id @default(cuid())
  userId    String
  status    String   @default("PENDING")
  total     Int
  createdAt DateTime @default(now())

  @@index([userId])
}

model SiteSetting {
  key   String @unique
  value String @db.Text
}
`;

describe.skipIf(!enabled)("a generated project with every integration block really builds", () => {
  beforeAll(() => {
    const photo = { src: "https://images.pexels.com/photos/1/pexels-photo-1.jpeg", alt: "Chai", credit: { name: "Asha", url: "https://www.pexels.com/@asha", source: "Pexels" as const, sourceUrl: "https://www.pexels.com/photo/1/" } };
    const frontend = applyDesign(applyBlockFiles(applyQualityFrontend(FRONTEND, true), "frontend", BLOCKS), { theme: "saffron", images: { hero: photo } });
    const backend = applyBlockFiles(applyQualityBackend(BACKEND), "backend", BLOCKS);
    const database = applyBlockSchema(SCHEMA, BLOCKS);
    fs.rmSync(dir, { recursive: true, force: true });
    const project = assembleProject({ spec: "# Chai Shop\n", qa: "qa", flow: "", frontend, backend, database });
    expect(project.rejected).toEqual([]);
    projectFiles = project.files;
    for (const f of project.files) {
      const t = path.join(dir, f.path);
      fs.mkdirSync(path.dirname(t), { recursive: true });
      fs.writeFileSync(t, f.content);
    }
    sh("npm install --no-audit --no-fund --ignore-scripts");
    sh("npx prisma generate");
  }, 420_000);

  afterAll(() => {
    // Windows can hold a file of the generated Prisma client for a moment: retry, and never fail the tests over a temp folder
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch (e) {
      console.warn("could not delete " + dir + ": " + (e as Error).message);
    }
  });

  it("passes the strict type check with the real Next.js, React and Prisma types", () => {
    let out = "";
    try {
      out = sh("npx tsc --noEmit 2>&1");
    } catch (e: any) {
      out = String(e.stdout || "") + String(e.stderr || "");
    }
    expect(out.trim()).toBe("");
  }, 300_000);

  it("builds for production, with every block route in the route list", () => {
    let out = "";
    try {
      out = sh("npx next build 2>&1");
    } catch (e: any) {
      out = String(e.stdout || "") + String(e.stderr || "");
    }
    expect(out).toContain("Compiled successfully");
    for (const r of ["/api/webhooks/razorpay", "/api/webhooks/stripe", "/api/payments/razorpay/verify", "/api/auth/google/callback", "/api/files/[id]", "/api/notifications"]) expect(out).toContain(r);
    // the design system really reached the CSS: Tailwind generated the theme colours, and the saffron theme is in it
    const cssDir = path.join(dir, ".next", "static", "css");
    const css = fs.readdirSync(cssDir).map((f) => fs.readFileSync(path.join(cssDir, f), "utf8")).join("\n");
    expect(css).toMatch(/rgb\(var\(--bc-primary,\s*67 56 202\)\s*\/\s*var\(--tw-bg-opacity/);
    expect(css).toContain("--bc-primary:194 65 12");
    expect(css).toMatch(/\.rounded-theme\{border-radius:var\(--bc-radius/);
    // SEO written by code compiles and is served: sitemap, robots, page titles of client pages
    for (const r of ["/sitemap.xml", "/robots.txt"]) expect(out).toContain(r);
    expect(projectFiles.some((f) => f.path === "app/contact/layout.tsx")).toBe(true);
    // the page-weight budget can read this build's route table, and the pages written by the rules pass accessibility
    const weights = pageWeights(out);
    expect(weights.map((w) => w.route)).toEqual(expect.arrayContaining(["/", "/contact", "/login"]));
    expect(weights.every((w) => w.firstLoadKb > 50 && w.firstLoadKb < 400)).toBe(true);
    expect(a11yFindings(projectFiles).filter((f) => f.blocking)).toEqual([]);
  }, 420_000);

  it("the same site type-checks against the Prisma client of EVERY database after conversion (lib/db-engines.ts)", () => {
    const original = new Map(projectFiles.map((f) => [f.path, f.content]));
    const failures: string[] = [];
    try {
      for (const engine of DB_ENGINES.filter((e) => e !== "postgresql")) {
        for (const f of convertProject(projectFiles, engine).files) fs.writeFileSync(path.join(dir, f.path), f.content);
        let out = "";
        try {
          sh("npx prisma generate 2>&1");
          out = sh("npx tsc --noEmit 2>&1");
        } catch (e: any) {
          out = String(e.stdout || "") + String(e.stderr || "");
        }
        if (out.trim()) failures.push(engine + ":\n" + out.trim().slice(0, 1500));
      }
    } finally {
      for (const [p, c] of original) fs.writeFileSync(path.join(dir, p), c);
      sh("npx prisma generate");
    }
    expect(failures).toEqual([]);
  }, 600_000);
});