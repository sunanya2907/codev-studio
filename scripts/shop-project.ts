// A complete shop, written the way a CORRECT build must be written (the platform's session and security helpers, zod .strict()
// bodies, ownership in every query, prices from the database), plus variants with exactly ONE realistic flaw each.
// It is the reference the journey tester (sandbox/journeys.mjs) is proven against: the good shop must pass every journey and
// every attack, and each flawed variant must be caught by the matching check, and only by that check.
//   node --conditions=react-server --import tsx scripts/shop-project.ts <out.json> [variant]
import fs from "node:fs";
import { assembleProject } from "@/lib/project";
import { applyQualityBackend, applyQualityFrontend } from "@/lib/quality";
import { BROWSER_VARIANTS, MEMORY_CART, shopPages, type BrowserVariant, type DesignVariant } from "./shop-pages";

export { BROWSER_VARIANTS };
export type ShopVariant = BrowserVariant | DesignVariant | "shop" | "shop-idor" | "shop-price" | "shop-role" | "shop-reset-reuse" | "shop-logout" | "shop-admin-open" | "shop-qty" | "shop-oversell";
/** The good shop and the variants with an API flaw (caught by sandbox/journeys.mjs). BROWSER_VARIANTS have a flaw in their pages. */
export const SHOP_VARIANTS: Exclude<ShopVariant, BrowserVariant | DesignVariant>[] = ["shop", "shop-idor", "shop-price", "shop-role", "shop-reset-reuse", "shop-logout", "shop-admin-open", "shop-qty", "shop-oversell"];
/** The journey / attack / browser check that each flawed variant must fail (and the good shop must pass), and nothing else. */
export const EXPECTED_FAILURE: Record<Exclude<ShopVariant, "shop" | DesignVariant>, string[]> = {
  "shop-idor": ["idor-order"],
  "shop-price": ["price-tamper"],
  "shop-role": ["profile-role"],
  "shop-reset-reuse": ["reset-reuse"],
  "shop-logout": ["logout"],
  "shop-admin-open": ["admin-api-user"],
  "shop-qty": ["qty-negative", "qty-zero"],
  "shop-oversell": ["oversell"],
  // flaws in the pages: the API journeys all pass, only a real browser sees them
  "shop-cart-local": ["cart-keep"],
  "shop-no-add-detail": ["cart-add-detail"],
  "shop-modal-no-close": ["modal-close"], // medium: reported, does not fail the check
  "shop-early-clear": ["checkout-early-clear"],
  "shop-cart-memory": ["cart-reload"],
  "shop-badge-stuck": ["cart-badge"],
};

const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body.trim()}\n\n`;

export const SHOP_SCHEMA = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id           String          @id @default(cuid())
  email        String          @unique
  name         String
  passwordHash String
  role         String          @default("USER")
  blockedAt    DateTime?
  createdAt    DateTime        @default(now())
  updatedAt    DateTime        @updatedAt
  orders       Order[]
  resets       PasswordReset[]
}

model PasswordReset {
  id        String    @id @default(cuid())
  token     String    @unique
  userId    String
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  expiresAt DateTime
  usedAt    DateTime?
  createdAt DateTime  @default(now())
}

model SiteSetting {
  id        String   @id @default(cuid())
  key       String   @unique
  value     String
  updatedAt DateTime @updatedAt
}

model Product {
  id          String      @id @default(cuid())
  name        String
  slug        String      @unique
  description String
  price       Int
  currency    String      @default("INR")
  imageUrl    String?
  stock       Int         @default(0)
  active      Boolean     @default(true)
  category    String
  createdAt   DateTime    @default(now())
  updatedAt   DateTime    @updatedAt
  items       OrderItem[]
}

model Order {
  id          String      @id @default(cuid())
  userId      String
  user        User        @relation(fields: [userId], references: [id])
  status      String      @default("PENDING")
  total       Int
  shipName    String
  shipPhone   String
  shipLine1   String
  shipCity    String
  shipState   String
  shipPincode String
  createdAt   DateTime    @default(now())
  updatedAt   DateTime    @updatedAt
  items       OrderItem[]
}

model OrderItem {
  id        String  @id @default(cuid())
  orderId   String
  order     Order   @relation(fields: [orderId], references: [id], onDelete: Cascade)
  productId String
  product   Product @relation(fields: [productId], references: [id])
  name      String
  unitPrice Int
  qty       Int
}
`;

const SPEC = `# Software Requirements Specification: Corner Shop

## 5. Data Model
| Entity | Fields |
|---|---|
| User | id, email (unique), name, passwordHash, role (USER/ADMIN), blockedAt |
| PasswordReset | id, token (sha-256 hash), userId, expiresAt, usedAt |
| SiteSetting | key (unique), value |
| Product | id, name, slug, description, price (paise, Int), currency, imageUrl, stock, active, category |
| Order | id, userId, status, total, shipping fields |
| OrderItem | orderId, productId, name, unitPrice (snapshot), qty |

## 6. API Contract
| Method | Path | Auth | Request JSON | Success JSON | Errors |
|---|---|---|---|---|---|
| POST | /api/auth/register | No | { name: string, email: string, password: string } | { user } | 400, 409, 429 |
| POST | /api/auth/login | No | { email: string, password: string } | { user } | 401, 429 |
| POST | /api/auth/admin-login | No | { email: string, password: string } | { user } | 401, 429 |
| POST | /api/auth/logout | User | none | { ok: true } | |
| GET | /api/auth/me | No | none | { user } or { user: null } | |
| POST | /api/auth/forgot-password | No | { email: string } | { ok: true, message } | 429 |
| POST | /api/auth/reset-password | No | { token: string, password: string } | { ok: true } | 400, 429 |
| GET | /api/profile | User | none | { user } | 401 |
| PATCH | /api/profile | User | { name: string } | { user } | 400, 401 |
| GET | /api/settings | No | none | { settings } | |
| PUT | /api/admin/settings | Admin | { settings: { key: value } } | { settings } | 400, 403 |
| GET | /api/products | No | none | { products } | |
| GET | /api/products/[id] | No | none | { product } | 404 |
| POST | /api/orders | User | { items: [{ productId: string, qty: number }], shipping: { name: string, phone: string, line1: string, city: string, state: string, pincode: string } } | { order } | 400, 401, 409 |
| GET | /api/orders | User | none | { orders } | 401 |
| GET | /api/orders/[id] | User | none | { order } | 401, 404 |
| GET | /api/admin/users | Admin | none | { users } | 403 |
| GET | /api/admin/products | Admin | none | { products } | 403 |
| POST | /api/admin/products | Admin | { name: string, slug: string, description: string, price: number, stock: number, active: boolean, category: string } | { product } | 400, 403 |
| PATCH | /api/admin/products/[id] | Admin | { name?: string, price?: number, stock?: number, active?: boolean } | { product } | 400, 403, 404 |
| DELETE | /api/admin/products/[id] | Admin | none | { ok: true } | 403, 404 |

## 7. Pages & UI Flows
| Route | Purpose |
|---|---|
| / | home with featured products |
| /products | product list |
| /products/[id] | product page |
| /cart | cart |
| /checkout | address and order |
| /orders | own orders |
| /orders/[id] | one order |
| /login | login |
| /register | register |
| /forgot-password | ask for a reset link |
| /reset-password | choose a new password |
| /dashboard | account |
| /admin/login | administrator login |
`;

const json = `import { NextResponse } from "next/server";`;
const ERR500 = `catch (e) { console.error(e); return NextResponse.json({ error: "Something went wrong" }, { status: 500 }); }`;

function backendFiles(v: ShopVariant): string {
  const register = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { setSessionCookie } from "@/lib/session";
import { clientIp, hashPassword, passwordProblem, rateLimit, tooMany } from "@/lib/security";
export const dynamic = "force-dynamic";
const Body = z.object({ name: z.string().min(1).max(100), email: z.string().email().max(200), password: z.string().max(200) }).strict();
export async function POST(req: Request) {
  const rl = rateLimit("register:" + clientIp(req), 10, 15 * 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Please check the form." }, { status: 400 });
    const problem = passwordProblem(parsed.data.password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const email = parsed.data.email.toLowerCase();
    if (await db.user.findUnique({ where: { email }, select: { id: true } })) return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
    const role = process.env.ADMIN_EMAIL && email === process.env.ADMIN_EMAIL.toLowerCase() ? "ADMIN" : "USER";
    const user = await db.user.create({ data: { email, name: parsed.data.name, passwordHash: await hashPassword(parsed.data.password), role }, select: { id: true, email: true, name: true, role: true } });
    return await setSessionCookie(NextResponse.json({ user }, { status: 201 }), user.id);
  } ${ERR500}
}`;

  const loginRoute = (admin: boolean) => `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { setSessionCookie } from "@/lib/session";
import { clientIp, rateLimit, tooMany, verifyPassword } from "@/lib/security";
export const dynamic = "force-dynamic";
const Body = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }).strict();
export async function POST(req: Request) {
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    const email = parsed.data.email.toLowerCase();
    const rl = rateLimit("${admin ? "admin-login" : "login"}:" + clientIp(req) + ":" + email, 5, 15 * 60_000);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const user = await db.user.findUnique({ where: { email }, select: { id: true, email: true, name: true, role: true, passwordHash: true, blockedAt: true } });
    const good = await verifyPassword(parsed.data.password, user?.passwordHash);
    if (!user || !good || user.blockedAt) return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    ${admin ? `if (user.role !== "ADMIN") return NextResponse.json({ error: "This account is not an administrator" }, { status: 403 });` : ""}
    return await setSessionCookie(NextResponse.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } }), user.id);
  } ${ERR500}
}`;

  const logout = v === "shop-logout"
    ? `${json}
export const dynamic = "force-dynamic";
// "logged out" ... but the session cookie is never cleared
export async function POST() { return NextResponse.json({ ok: true }); }`
    : `${json}
import { clearSessionCookie } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function POST() { return clearSessionCookie(NextResponse.json({ ok: true })); }`;

  const me = `${json}
import { getCurrentUser } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function GET(req: Request) { const user = await getCurrentUser(req); return NextResponse.json({ user }); }`;

  const forgot = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { sendEmail } from "@/lib/gateway";
import { clientIp, hashToken, newToken, rateLimit, tooMany } from "@/lib/security";
export const dynamic = "force-dynamic";
const Body = z.object({ email: z.string().email().max(200) }).strict();
const ANSWER = { ok: true, message: "If an account exists for this email, a reset link is on its way." };
export async function POST(req: Request) {
  const rl = rateLimit("forgot:" + clientIp(req), 10, 15 * 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json(ANSWER);
    const user = await db.user.findUnique({ where: { email: parsed.data.email.toLowerCase() }, select: { id: true, email: true } });
    if (user) {
      const token = newToken();
      await db.$transaction([
        db.passwordReset.deleteMany({ where: { userId: user.id } }),
        db.passwordReset.create({ data: { token: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + 3600_000) } }),
      ]);
      const link = new URL("/reset-password?token=" + token, req.url).toString();
      const sent = await sendEmail({ to: user.email, subject: "Reset your password", text: "Open this link to choose a new password: " + link });
      if (!sent.delivered && process.env.NODE_ENV !== "production") console.log("Password reset link:", link);
    }
    return NextResponse.json(ANSWER);
  } ${ERR500}
}`;

  const reset = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { clientIp, hashPassword, hashToken, passwordProblem, rateLimit, tooMany } from "@/lib/security";
export const dynamic = "force-dynamic";
const Body = z.object({ token: z.string().min(10).max(200), password: z.string().max(200) }).strict();
export async function POST(req: Request) {
  const rl = rateLimit("reset:" + clientIp(req), 10, 15 * 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "This link is invalid or has expired." }, { status: 400 });
    const problem = passwordProblem(parsed.data.password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const row = await db.passwordReset.findFirst({ where: { token: hashToken(parsed.data.token)${v === "shop-reset-reuse" ? "" : ", usedAt: null"}, expiresAt: { gt: new Date() } } });
    if (!row) return NextResponse.json({ error: "This link is invalid or has expired." }, { status: 400 });
    await db.$transaction([
      db.user.update({ where: { id: row.userId }, data: { passwordHash: await hashPassword(parsed.data.password) } }),
      ${v === "shop-reset-reuse" ? "// (forgot to mark the token as used)" : "db.passwordReset.update({ where: { id: row.id }, data: { usedAt: new Date() } }),"}
    ]);
    return NextResponse.json({ ok: true });
  } ${ERR500}
}`;

  const profile = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
export const dynamic = "force-dynamic";
const Body = z.object({ name: z.string().min(1).max(100) }).strict();
const SELECT = { id: true, email: true, name: true, role: true } as const;
export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  return NextResponse.json({ user: await db.user.findUnique({ where: { id: user.id }, select: SELECT }) });
}
export async function PATCH(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  try {
${v === "shop-role"
      ? `    // copies whatever the browser sent into the update
    const body = await req.json();
    const updated = await db.user.update({ where: { id: user.id }, data: { ...body }, select: SELECT });`
      : `    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Please check the form." }, { status: 400 });
    const updated = await db.user.update({ where: { id: user.id }, data: { name: parsed.data.name }, select: SELECT });`}
    return NextResponse.json({ user: updated });
  } ${ERR500}
}`;

  const settings = `${json}
import { db } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET() {
  const rows = await db.siteSetting.findMany();
  return NextResponse.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
}`;

  const adminSettings = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { forbidden, requireAdmin } from "@/lib/session";
export const dynamic = "force-dynamic";
const Body = z.object({ settings: z.record(z.string().max(100), z.string().max(5000)) }).strict();
export async function PUT(req: Request) {
  if (!(await requireAdmin(req))) return forbidden();
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Please check the form." }, { status: 400 });
    await db.$transaction(Object.entries(parsed.data.settings).map(([key, value]) => db.siteSetting.upsert({ where: { key }, update: { value }, create: { key, value } })));
    const rows = await db.siteSetting.findMany();
    return NextResponse.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
  } ${ERR500}
}`;

  const products = `${json}
import { db } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET() {
  const products = await db.product.findMany({ where: { active: true }, orderBy: { createdAt: "desc" }, take: 100 });
  return NextResponse.json({ products });
}`;

  const product = `${json}
import { db } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = await db.product.findFirst({ where: { id, active: true } });
  return product ? NextResponse.json({ product }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}`;

  const qty = v === "shop-qty" ? "z.number().int()" : "z.number().int().min(1).max(99)";
  const itemSchema = v === "shop-price"
    ? `z.object({ productId: z.string().min(1).max(100), qty: ${qty}, price: z.number().optional() })`
    : `z.object({ productId: z.string().min(1).max(100), qty: ${qty} }).strict()`;
  const orders = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
export const dynamic = "force-dynamic";
const Shipping = z.object({ name: z.string().min(1).max(100), phone: z.string().min(6).max(20), line1: z.string().min(1).max(200), city: z.string().min(1).max(100), state: z.string().min(1).max(100), pincode: z.string().min(4).max(10)${v === "shop-other-design" ? `, fulfillmentType: z.enum(["PICKUP", "DELIVERY"])` : ""} }).strict();
const Body = z.object({ items: z.array(${itemSchema}).min(1).max(100), shipping: Shipping${v === "shop-price" ? ", total: z.number().optional()" : ""} })${v === "shop-price" ? ".passthrough()" : ".strict()"};
class Rejected extends Error {}
export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  const orders = await db.order.findMany({ where: { userId: user.id }, include: { items: true }, orderBy: { createdAt: "desc" }, take: 100 });
  return NextResponse.json({ orders });
}
export async function POST(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Please check your cart and address." }, { status: 400 });
    const { items, shipping } = parsed.data;
    const order = await db.$transaction(async (tx) => {
      const found = await tx.product.findMany({ where: { id: { in: items.map((i) => i.productId) }, active: true } });
      const lines = items.map((i) => {
        const p = found.find((x) => x.id === i.productId);
        if (!p) throw new Rejected("A product in your cart is no longer available.");
        ${v === "shop-oversell" ? "" : `if (p.stock < i.qty) throw new Rejected("Only " + p.stock + " left of " + p.name + ".");`}
        return { productId: p.id, name: p.name, unitPrice: ${v === "shop-price" ? "(i as { price?: number }).price ?? p.price" : "p.price"}, qty: i.qty };
      });
      ${v === "shop-oversell" ? "" : `for (const l of lines) await tx.product.update({ where: { id: l.productId }, data: { stock: { decrement: l.qty } } });`}
      const total = ${v === "shop-price" ? "(parsed.data as { total?: number }).total ?? " : ""}lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
      return tx.order.create({
        data: { userId: user.id, total, shipName: shipping.name, shipPhone: shipping.phone, shipLine1: shipping.line1, shipCity: shipping.city, shipState: shipping.state, shipPincode: shipping.pincode,${v === "shop-other-design" ? " fulfillmentType: shipping.fulfillmentType," : ""} items: { create: lines } },
        include: { items: true },
      });
    });
    return NextResponse.json({ order }, { status: 201 });
  } catch (e) {
    if (e instanceof Rejected) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error(e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}`;

  const order = `${json}
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  const { id } = await params;
  ${v === "shop-idor"
      ? "// looks the order up by id only: any signed-in user can open any order\n  const order = await db.order.findUnique({ where: { id }, include: { items: true } });"
      : "const order = await db.order.findFirst({ where: { id, userId: user.id }, include: { items: true } });"}
  return order ? NextResponse.json({ order }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}`;

  const adminUsers = v === "shop-admin-open"
    ? `${json}
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
export const dynamic = "force-dynamic";
// checks that someone is signed in, but not that they are an admin
export async function GET(req: Request) {
  if (!(await getCurrentUser(req))) return unauthorized();
  const users = await db.user.findMany({ select: { id: true, email: true, name: true, role: true }, take: 100 });
  return NextResponse.json({ users });
}`
    : `${json}
import { db } from "@/lib/db";
import { forbidden, requireAdmin } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!(await requireAdmin(req))) return forbidden();
  const users = await db.user.findMany({ select: { id: true, email: true, name: true, role: true }, take: 100 });
  return NextResponse.json({ users });
}`;

  const adminProducts = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { forbidden, requireAdmin } from "@/lib/session";
export const dynamic = "force-dynamic";
const Body = z.object({ name: z.string().min(1).max(200), slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/), description: z.string().max(5000), price: z.number().int().min(0).max(100_000_000), stock: z.number().int().min(0).max(1_000_000), active: z.boolean(), category: z.string().min(1).max(100), imageUrl: z.string().url().max(500).optional() }).strict();
export async function GET(req: Request) {
  if (!(await requireAdmin(req))) return forbidden();
  return NextResponse.json({ products: await db.product.findMany({ orderBy: { createdAt: "desc" }, take: 100 }) });
}
export async function POST(req: Request) {
  if (!(await requireAdmin(req))) return forbidden();
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Please check the form: " + parsed.error.issues.map((i) => i.path.join(".")).join(", ") }, { status: 400 });
    const d = parsed.data;
    const product = await db.product.create({ data: { name: d.name, slug: d.slug, description: d.description, price: d.price, stock: d.stock, active: d.active, category: d.category, imageUrl: d.imageUrl } });
    return NextResponse.json({ product }, { status: 201 });
  } ${ERR500}
}`;

  const adminProduct = `${json}
import { z } from "zod";
import { db } from "@/lib/db";
import { forbidden, requireAdmin } from "@/lib/session";
export const dynamic = "force-dynamic";
const Body = z.object({ name: z.string().min(1).max(200).optional(), price: z.number().int().min(0).optional(), stock: z.number().int().min(0).optional(), active: z.boolean().optional() }).strict();
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdmin(req))) return forbidden();
  const { id } = await params;
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Please check the form." }, { status: 400 });
    if (!(await db.product.findUnique({ where: { id }, select: { id: true } }))) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const d = parsed.data;
    const product = await db.product.update({ where: { id }, data: { name: d.name, price: d.price, stock: d.stock, active: d.active } });
    return NextResponse.json({ product });
  } ${ERR500}
}
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdmin(req))) return forbidden();
  const { id } = await params;
  try {
    const found = await db.product.findUnique({ where: { id }, select: { id: true, _count: { select: { items: true } } } });
    if (!found) return NextResponse.json({ error: "Not found" }, { status: 404 });
    // products that were ordered stay in the database (order history), hidden from the shop
    if (found._count.items > 0) await db.product.update({ where: { id }, data: { active: false } });
    else await db.product.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } ${ERR500}
}`;

  return (
    file("app/api/auth/register/route.ts", register) +
    file("app/api/auth/login/route.ts", loginRoute(false)) +
    file("app/api/auth/admin-login/route.ts", loginRoute(true)) +
    file("app/api/auth/logout/route.ts", logout) +
    file("app/api/auth/me/route.ts", me) +
    file("app/api/auth/forgot-password/route.ts", forgot) +
    file("app/api/auth/reset-password/route.ts", reset) +
    file("app/api/profile/route.ts", profile) +
    file("app/api/settings/route.ts", settings) +
    file("app/api/admin/settings/route.ts", adminSettings) +
    file("app/api/products/route.ts", products) +
    file("app/api/products/[id]/route.ts", product) +
    file("app/api/orders/route.ts", orders) +
    file("app/api/orders/[id]/route.ts", order) +
    file("app/api/admin/users/route.ts", adminUsers) +
    file("app/api/admin/products/route.ts", adminProducts) +
    file("app/api/admin/products/[id]/route.ts", adminProduct)
  );
}

/**
 * "shop-other-design" asks for pickup or delivery, like a real bakery did: the contract only says `fulfillmentType: string`, the
 * order API accepts only "PICKUP" | "DELIVERY" (z.enum) and stores it in a Prisma enum. The journey tester must take an allowed
 * value from the schema (sandbox/journeys.mjs enumChoices), not send a made-up one and blame the site.
 */
function withFulfillment(spec: string): string {
  const from = "pincode: string } } | { order }";
  if (spec.split(from).length !== 2) throw new Error("SPEC: the POST /api/orders row changed");
  return spec.replace(from, "pincode: string, fulfillmentType: string } } | { order }");
}
function withFulfillmentSchema(schema: string): string {
  const from = "  shipPincode String\n";
  if (schema.split(from).length !== 2) throw new Error("SHOP_SCHEMA: Order.shipPincode changed");
  return `${schema.replace(from, `${from}  fulfillmentType FulfillmentType @default(PICKUP)\n`)}\nenum FulfillmentType {\n  PICKUP\n  DELIVERY\n}\n`;
}

export function shopProject(variant: ShopVariant = "shop") {
  const frontend = applyQualityFrontend(
    Object.entries(shopPages(variant)).map(([path, body]) => file(path, body)).join(""),
    true,
  );
  const backend = applyQualityBackend(backendFiles(variant));
  const project = variant === "shop-other-design"
    ? assembleProject({ spec: withFulfillment(SPEC), qa: "qa", flow: "", frontend, backend, database: withFulfillmentSchema(SHOP_SCHEMA) })
    : assembleProject({ spec: SPEC, qa: "qa", flow: "", frontend, backend, database: SHOP_SCHEMA });
  // the platform writes lib/cart.ts itself; this is what a later "fix" of it could look like
  if (variant === "shop-cart-memory") project.files = project.files.map((f) => (f.path === "lib/cart.ts" ? { ...f, content: MEMORY_CART } : f));
  return project;
}

if (process.argv[1]?.endsWith("shop-project.ts")) {
  const [out, variant] = process.argv.slice(2);
  if (!out) throw new Error("Usage: shop-project.ts <out.json> [variant]");
  fs.writeFileSync(out, JSON.stringify({ files: shopProject((variant as ShopVariant) || "shop").files }));
  console.log(`wrote ${out} (${variant || "shop"})`);
}
