import "server-only"; // build fails if a client component ever imports this file
// Quality + security layer for the websites that Build_Core GENERATES.
//
// Three parts:
//   1. RULES: prompt blocks every agent receives (UX rules, shop/cart rules, security rules).
//   2. PROVIDED FILES: small files that are written by code, not by the AI, so the important things can never be
//      forgotten or written wrongly: AuthShell (Back + Close buttons on every login/register page), the shared cart,
//      and the secure session + security helpers.
//   3. CHECKS: plain-code inspections of the generated files (no AI). Their findings are facts. They drive one
//      automatic repair pass at build time and are listed in the QA report.
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";
import { blockProtectedPaths } from "@/lib/blocks/catalog";
import { designProtectedPaths } from "@/lib/design/catalog";

// ---------------------------------------------------------------------------------------------------------------
// 1. RULES
// ---------------------------------------------------------------------------------------------------------------

const COMMERCE_RE =
  /\b(shop|store|e-?commerce|cart|checkout|product|products|order|orders|buy|sell|seller|marketplace|catalog|catalogue|inventory|merchandise|boutique|grocery|restaurant menu|food delivery)\b/i;

/** True when the idea / SRS is a shop-like app (cart, checkout, orders). */
export const isCommerceText = (s: string) => COMMERCE_RE.test(s);

// Online payments for generated sites are an integration block now (lib/blocks: Razorpay + Stripe, webhooks, PayButton).

export const COMMERCE_CONTRACT = `
COMMERCE (this idea sells things): the data model includes Product (name, slug, description, price as integer minor units or Decimal, currency, imageUrl, stock Int, active Boolean, category), Order (userId, status PENDING|PAID|SHIPPED|DELIVERED|CANCELLED, total, shipping address fields) and OrderItem (orderId, productId, name, unitPrice SNAPSHOT, qty). The cart lives in the browser (shared store), so there is NO cart table. Section 6 includes GET /api/products, GET /api/products/[id], POST /api/orders whose request body is ONLY { items: [{ productId, qty }], shipping } (never prices or totals: the server computes them), GET /api/orders and GET /api/orders/[id] (own orders only), plus admin product and order management. Section 7 includes /products, /products/[id], /cart, /checkout, /orders, /orders/[id], /admin/products, /admin/orders.`;

export const ADMIN_CONTENT_RULES = `
ADMIN CONTENT AND MEDIA (mandatory for EVERY site): the owner manages the website from the admin area without touching code.
- IMAGES: every resource that shows a picture (product, course, doctor, post, banner, team member ...) has an imageUrl String? field, and its admin create/edit form uses the provided component: import ImageUpload from "@/components/admin/ImageUpload"; <ImageUpload value={form.imageUrl} onChange={(url) => setForm({ ...form, imageUrl: url })} label="Image" />. It uploads through POST /api/upload (admin only, PNG/JPG/WEBP/GIF up to 2 MB), shows a preview and a Remove button. Do NOT write that component or app/api/upload/route.ts: they are provided.
- SITE CONTENT: a SiteSetting entity (key String @unique, value String) stores the editable texts and images of the public pages with keys such as "site.name", "site.logo", "hero.title", "hero.subtitle", "hero.image", "about.text", "contact.email", "contact.phone", "contact.address", "footer.text". GET /api/settings (public) returns { "settings": { "<key>": "<value>", ... } }. PUT /api/admin/settings (ADMIN only, zod-validated, values max 5000 characters) takes { "settings": { "<key>": "<value>" } }, upserts every key and returns { "settings": {...} }. The admin page /admin/content (linked in the admin sidebar) edits all of them: text inputs, textareas and an ImageUpload for the image keys. The navbar (site name and logo), the home hero (title, subtitle, image), the about and contact pages and the footer read GET /api/settings and fall back to sensible defaults when a key is missing.
- Every admin management page (list, create, edit, delete) must work completely, so the owner can add products, posts or any content and see it on the public pages straight away.`;

export const UX_RULES = `
UX QUALITY RULES (mandatory, each one is checked by code after the build):
- AUTH PAGES: /login, /register, /forgot-password, /reset-password and /admin/login MUST be wrapped in the provided shell: import AuthShell from "@/components/AuthShell"; and render <AuthShell>...your page...</AuthShell> (the default export of the page returns it). AuthShell already draws a visible "Back" button (top left) and a Close "X" button (top right) and closes on the Esc key, so a visitor is never trapped on a login page. Do NOT write components/AuthShell.tsx. Besides that, every auth card has a "Back to home" text link, cross links (login <-> register, "Forgot password?"), a show/hide password button, proper autoComplete attributes, inline field errors and a submit button that is disabled and shows a spinner while the request runs (no double submit).
- AFTER LOGIN: go to the validated "next" query value (must start with a single "/", never "//" or a full URL) otherwise /dashboard. Logout calls POST /api/auth/logout then goes to "/".
- MODALS / DRAWERS / POPUPS / LIGHTBOXES (cart drawer, quick view, confirm dialog, image viewer, mobile menu): each has a visible X close button with aria-label, closes on the Esc key and on a click on the dark backdrop, locks page scroll while open and ALWAYS unlocks it on close/unmount, and returns focus. The dialog element has role="dialog" aria-modal="true" and its X close button has the attribute data-close. Destructive actions (delete, cancel order, clear cart) ask for confirmation in an in-page dialog (never window.confirm / alert).
- EVERY PAGE except home has a clear way back: breadcrumb or "Back" link. Detail pages have "Back to <list>". Dashboards and admin pages have the sidebar/navbar with a Home link and Log out.
- NO DEAD UI: every button has a working onClick or type="submit" inside a form; every link has a real href to a page that EXISTS in this build (never href="#" or empty); every navbar/footer/sidebar item opens a page you built; every list renders from data with a stable key; every list has an empty state; every request has loading and error states. Do not leave "coming soon" placeholders.
- Forms validate on the client with the same rules as the server, show the server's error message, and give success feedback. Inputs are at least 16px (text-base) so phones do not zoom.
- EVERY PAGE AND COMPONENT IS A CLIENT COMPONENT: it starts with "use client"; and is a normal function (export default function Page()). NEVER write "export default async function", never use next/headers, cookies(), headers(), server actions or "use server", and never await data in the component body. Load data inside useEffect with the api() helper (or fetch with credentials: "include") and keep loading, error and empty states. Async server components break the Live Preview and cannot call the site's own /api with a relative address.
- The page must never crash on bad data: guard against null/undefined API fields, and wrap localStorage/sessionStorage access in try/catch.`;

export const SHOP_RULES = `
SHOP RULES (this app sells things; the cart must be perfect):
- TEST MARKERS (mandatory attributes; the automatic browser test finds the cart by them, whatever the wording or language): every Add-to-cart button has data-cart-add={product.id}; the navbar badge element that shows the number has data-cart-count={count} (always rendered, also when it is 0); each line of /cart has data-cart-line={item.id}; the element that wraps the quantity stepper has data-cart-qty={item.qty} and contains the minus button first, then the number, then the plus button; each Remove button has data-cart-remove={item.id}; the button that places the order on /checkout has data-checkout-submit; every modal or drawer close button has data-close.
- ONE shared cart store, already written for you: import { useCart } from "@/lib/cart"; (do NOT write lib/cart.ts and NEVER keep the cart in useState of a single page, and NEVER write your own CartProvider / CartContext: the shared store needs no provider and works on every page, also in the Live Preview, which does not run app/layout.tsx). const { items, count, total, add, setQty, remove, clear } = useCart(); add({ id, name, price, image }) adds one unit (or +1 when it is already in the cart), setQty(id, qty), remove(id). It survives page changes and reloads and shows the same items everywhere. price is only for display.
- An "Add to cart" button exists on EVERY place a product appears (home featured products, list cards, search results, detail page) and always calls add() with the full product snapshot (id, name, price, image). After adding, show clear feedback (button shows "Added", a toast, or the cart drawer opens). Out-of-stock products show a disabled "Out of stock" button.
- The Navbar shows a cart icon with a live item-count badge (from useCart().count) that links to /cart.
- /cart lists EVERY item of useCart().items: image, name, unit price, quantity stepper (minimum 1, maximum 99 or the stock), line total, a Remove button, the subtotal, a friendly empty state with a "Continue shopping" link, a "Clear cart" button (with confirm dialog) and a "Proceed to checkout" button (disabled when the cart is empty).
- /checkout is for signed-in users (a visitor is sent to /login?next=/checkout and the cart is kept). It sends ONLY [{ productId: item.id, qty: item.qty }] plus the address to POST /api/orders. Prices, totals and stock are always decided by the server. Call clear() ONLY after the server confirmed the order. If the server rejects an item (unavailable, not enough stock, price changed) show the message and fix the cart. Then go to /orders/<id> with a success message.
- /orders and /orders/[id] list and show the signed-in user's own orders.`;

export const SECURITY_FRONTEND_RULES = `
SECURITY RULES FOR THE FRONTEND (mandatory):
- Never use dangerouslySetInnerHTML, innerHTML, document.write, eval or new Function. Render user text as normal React text.
- Never store passwords, tokens, JWTs or personal data in localStorage/sessionStorage/cookies from JavaScript. The login cookie is httpOnly and set by the server. localStorage is allowed only for the cart and harmless UI preferences.
- Hiding a button or redirecting by role in the browser is only for convenience: the server checks every permission again.
- External links use target="_blank" together with rel="noopener noreferrer". Never build a redirect target from user input without checking it starts with a single "/".
- Never put a secret in NEXT_PUBLIC_* variables, in code, or in a console.log. Show friendly error messages, never stack traces.`;

/** Describes the backend helper files that are written by code. */
export const BACKEND_PROVIDED = `
PROVIDED FILES (written by code, always present; do NOT write lib/session.ts or lib/security.ts, only import them):
- import { getCurrentUser, requireAdmin, setSessionCookie, clearSessionCookie, unauthorized, forbidden, type SessionUser } from "@/lib/session";
  getCurrentUser(req): Promise<SessionUser | null>  (SessionUser = { id, email, name, role }; reads the signed httpOnly cookie "session", reloads the user from the database and returns null for unknown or blocked users)
  requireAdmin(req): Promise<SessionUser | null>  (null unless role === "ADMIN"; then: return the user ? continue : forbidden())
  await setSessionCookie(res: NextResponse, userId): Promise<NextResponse>  (use it on login, admin-login, register and after a password reset; never set cookies yourself)
  clearSessionCookie(res: NextResponse): NextResponse  (logout)
  unauthorized() -> 401 JSON, forbidden() -> 403 JSON
- app/api/upload/route.ts (POST multipart "file", admin only, returns { url }) is provided too: do not write it.
- import { sendEmail, askAI, createCheckoutSession, isCheckoutPaid, gatewayConfigured } from "@/lib/gateway";  (do NOT write lib/gateway.ts)
  await sendEmail({ to, subject, text }): Promise<{ delivered, via, reason? }>  never throws. Use it for the password-reset link, order confirmations and contact-form notices. In the trial the email reaches only the account owner, so ALWAYS keep the same generic API answer whether it was delivered or not.
  await askAI(prompt, system?): Promise<string | null>  short AI answers for sites that need a chat assistant, summaries or suggestions. null = not available: show a friendly fallback.
  await createCheckoutSession({ items: [{ name, unitAmount, quantity }], currency, successUrl, cancelUrl, reference }): Promise<{ id, url, testMode } | null>  card payment page (unitAmount is an integer in the smallest currency unit, built from prices LOADED FROM THE DATABASE, never from the browser). await isCheckoutPaid(sessionId): Promise<boolean>.
- import { rateLimit, clientIp, tooMany, sameOrigin, passwordProblem, hashPassword, verifyPassword, newToken, hashToken, safeRedirect } from "@/lib/security";
  rateLimit(key, max, windowMs): { ok, retryAfter }  and tooMany(retryAfter) -> 429 JSON
  clientIp(req), sameOrigin(req): boolean
  passwordProblem(pw): string | null  (null when the password is strong enough)
  await hashPassword(pw), await verifyPassword(pw, hashOrNull)  (constant time, also when the user does not exist)
  newToken() random 64 hex chars, hashToken(token) sha-256 hex (store only the hash), safeRedirect(path, fallback)`;

export const SECURITY_BACKEND_RULES = `
SECURITY RULES FOR THE BACKEND (mandatory, each one is checked by code after the build):
1. LOGIN / ADMIN-LOGIN / REGISTER / FORGOT-PASSWORD / RESET-PASSWORD call rateLimit first (login: 5 tries per 15 minutes per ip+email, others 10 per 15 minutes per ip) and return tooMany(...) when blocked. Login and admin-login return the SAME generic 401 "Invalid email or password" for an unknown email, a wrong password and a blocked account, and always call verifyPassword (also when the user does not exist). forgot-password always answers 200 with the same text whether the email exists or not.
2. Passwords: reject weak ones with passwordProblem(), store only await hashPassword(pw). Never log or return a password, a hash or a token.
3. Reset tokens: newToken(), store ONLY hashToken(token) (expires in 1 hour, single use via usedAt, invalidate older tokens of that user). Never return the token in the API response; when no email provider is configured print the reset link to the server console only when NODE_ENV !== "production".
4. EVERY route except public reads and the auth routes starts with const user = await getCurrentUser(req); if (!user) return unauthorized();. Admin routes (app/api/admin/**) use requireAdmin(req). Roles are re-read from the database by getCurrentUser, never from the request.
5. OWNERSHIP (stops one user from reading or changing another user's data): every query for a user's record includes the owner in the where clause, for example db.order.findFirst({ where: { id, userId: user.id } }), and returns 404 when nothing matches. Never fetch by id alone and compare later. List routes filter by the signed-in user too.
6. MASS ASSIGNMENT: validate bodies with zod .strict() schemas with max lengths (strings .max(...), arrays .max(100)), and build prisma "data" from the validated fields explicitly. Never pass the request body or "...body" to prisma. A normal user can never set role, blockedAt, userId, price, total, status or any other protected field. Only an admin route may change role or blockedAt, and an admin cannot demote or block themselves.
7. MONEY AND STOCK: never trust a price, total, discount or stock from the client. Load products from the database, compute everything on the server, check stock and create the order with its items in ONE db.$transaction (decrement stock inside it). Quantities are integers from 1 to 99.
8. INJECTION: use Prisma query methods only. Never use $queryRawUnsafe or $executeRawUnsafe, never build SQL with string concatenation. List routes cap page size (take <= 100) and whitelist sort fields.
9. OUTPUT: use explicit select for user records and never return passwordHash, token hashes or internal fields. In catch blocks log the error on the server and return a generic { "error": "Something went wrong" } with status 500, never error.message or a stack trace.
10. EMAIL / AI / PAYMENT calls (sendEmail, askAI, createCheckoutSession) cost money or are limited: the route must call rateLimit() first and must never let a visitor choose the recipient of an email (a reset link goes only to the email of that account). Logout is POST. State changing routes are POST/PATCH/PUT/DELETE only (never GET). Never use Math.random for anything security related (use newToken()). No secrets or fallback secrets in code: configuration comes from process.env only.`;

export const QA_QUALITY = `
Also verify and report on these Build_Core quality rules (say OK or list each violation with the file): every auth page (/login, /register, /forgot-password, /reset-password, /admin/login) is wrapped in AuthShell (Back + Close buttons); every modal/drawer closes with X, Esc and backdrop; no dead buttons or links to pages that do not exist; for shops: the cart uses @/lib/cart everywhere, add-to-cart works on every product card and detail page, /cart shows every item with quantity and remove, checkout sends only productId+qty and the server recomputes prices; rate limiting on auth routes; ownership checks (IDOR) on every record route; no mass assignment; no secrets in code; httpOnly session cookie.`;

// ---------------------------------------------------------------------------------------------------------------
// 2. PROVIDED FILES (written by code)
// ---------------------------------------------------------------------------------------------------------------

const AUTH_SHELL = `"use client";
import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, X } from "lucide-react";

// Wraps every login / register / password page: a visible Back button, a Close (X) button and Esc to close,
// so a visitor is never stuck on an auth page.
export default function AuthShell({ children, home = "/" }: { children: ReactNode; home?: string }) {
  const router = useRouter();

  const close = () => router.push(home);
  const goBack = () => {
    try {
      const ref = document.referrer;
      if (ref && new URL(ref).origin === window.location.origin) {
        router.back();
        return;
      }
    } catch {}
    router.push(home);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") router.push(home);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, home]);

  return (
    <>
      <div
        className="pointer-events-none fixed inset-x-0 top-0 z-50 flex items-center justify-between gap-2 p-3 sm:p-4"
        style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}
      >
        <button
          type="button"
          onClick={goBack}
          data-back
          aria-label="Go back"
          className="pointer-events-auto inline-flex h-11 items-center gap-2 rounded-full border border-white/15 bg-black/60 px-4 text-sm font-medium text-white backdrop-blur transition hover:bg-black/80 focus:outline-none focus:ring-2 focus:ring-white/60"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </button>
        <button
          type="button"
          onClick={close}
          data-close
          aria-label="Close and go to the home page"
          className="pointer-events-auto inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white backdrop-blur transition hover:bg-black/80 focus:outline-none focus:ring-2 focus:ring-white/60"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      {children}
    </>
  );
}
`;

const IMAGE_UPLOAD = `"use client";
import { useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";

// Image field for admin forms: uploads through POST /api/upload (admin only) and returns the image address.
export default function ImageUpload({ value, onChange, label = "Image" }: { value?: string | null; onChange: (url: string) => void; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function pick(file?: File) {
    if (!file) return;
    setError("");
    if (!/^image\\/(png|jpe?g|webp|gif)$/.test(file.type)) return setError("Use a PNG, JPG, WEBP or GIF image.");
    if (file.size > 2 * 1024 * 1024) return setError("The image is too large (2 MB at most).");
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: fd, credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || "Upload failed.");
      onChange(data.url);
    } catch (e: any) {
      setError(e?.message || "Upload failed.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="space-y-2">
      <span className="block text-sm font-medium text-slate-300">{label}</span>
      <div className="flex flex-wrap items-center gap-3">
        {value ? (
          <img src={value} alt="Preview" className="h-20 w-20 rounded-lg border border-white/10 object-cover" />
        ) : (
          <div className="flex h-20 w-20 items-center justify-center rounded-lg border border-dashed border-white/20 text-slate-500">
            <ImagePlus className="h-6 w-6" aria-hidden="true" />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={busy}
            className="inline-flex h-11 items-center gap-2 rounded-lg border border-white/15 bg-white/10 px-4 text-sm font-medium text-white hover:bg-white/20 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="h-4 w-4" aria-hidden="true" />}
            {busy ? "Uploading..." : value ? "Change image" : "Upload image"}
          </button>
          {value ? (
            <button
              type="button"
              onClick={() => onChange("")}
              className="inline-flex h-11 items-center gap-2 rounded-lg border border-red-400/30 px-4 text-sm text-red-300 hover:bg-red-500/10"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" /> Remove
            </button>
          ) : null}
        </div>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" aria-label={label || "Image"} onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      {error ? <p className="text-sm text-red-400" role="alert">{error}</p> : null}
    </div>
  );
}
`;

const GATEWAY_LIB = `// Email, AI and card payments for this site. Written by Build_Core, not by the AI.
// With your own provider keys (RESEND_API_KEY + MAIL_FROM, GEMINI_API_KEY, STRIPE_SECRET_KEY) the providers are called
// directly. Without them, the temporary Build_Core trial gateway is used (BUILD_CORE_GATEWAY_URL + BUILD_CORE_GATEWAY_TOKEN
// from the exported .env): trial emails reach only the Build_Core account owner and payments are Stripe TEST mode.
type GwResult = { ok: boolean; status: number; data: any };

const gwBase = () => (process.env.BUILD_CORE_GATEWAY_URL || "").replace(/\\/+$/, "");
const gwToken = () => process.env.BUILD_CORE_GATEWAY_TOKEN || "";
export const gatewayConfigured = () => !!(gwBase() && gwToken());

async function gw(path: string, body: unknown): Promise<GwResult> {
  try {
    const r = await fetch(gwBase() + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + gwToken(), "Accept-Language": "en" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
      cache: "no-store",
    });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, data: {} };
  }
}

export type EmailResult = { delivered: boolean; via: "resend" | "gateway" | "none"; reason?: string };

/** Sends one email (html is optional and only used with your own Resend key). Never throws. Check "delivered" (the trial gateway only delivers to the Build_Core account owner). */
export async function sendEmail(input: { to: string; subject: string; text: string; html?: string }): Promise<EmailResult> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (key && from) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text, ...(input.html ? { html: input.html } : {}) }),
        signal: AbortSignal.timeout(20000),
      });
      return r.ok ? { delivered: true, via: "resend" } : { delivered: false, via: "resend", reason: "Email provider error " + r.status };
    } catch {
      return { delivered: false, via: "resend", reason: "Email provider unreachable" };
    }
  }
  if (gatewayConfigured()) {
    const r = await gw("/email", { to: input.to, subject: input.subject, text: input.text });
    return r.ok ? { delivered: true, via: "gateway" } : { delivered: false, via: "gateway", reason: String(r.data?.error || "Gateway error") };
  }
  return { delivered: false, via: "none", reason: "No email provider is configured." };
}

/** Short AI answer (max about 1000 tokens). Returns null when no provider is available. */
export async function askAI(prompt: string, system?: string): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY;
  if (key) {
    try {
      const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: (system ? system + "\\n\\n" : "") + prompt }] }], generationConfig: { maxOutputTokens: 1024 } }),
        signal: AbortSignal.timeout(30000),
      });
      const d: any = await r.json().catch(() => ({}));
      const t = d?.candidates?.[0]?.content?.parts?.[0]?.text;
      return r.ok && typeof t === "string" ? t : null;
    } catch {
      return null;
    }
  }
  if (gatewayConfigured()) {
    const r = await gw("/ai", { prompt, system });
    return r.ok && typeof r.data?.text === "string" ? r.data.text : null;
  }
  return null;
}

export type CheckoutInput = {
  items: { name: string; unitAmount: number; quantity: number }[]; // unitAmount in the smallest currency unit (cents, paise)
  currency: string; // "usd", "inr" ...
  successUrl: string; // may contain {CHECKOUT_SESSION_ID}
  cancelUrl: string;
  reference?: string; // your order id
};

/** Creates a card payment page. Returns null when no payment provider is available. Trial = Stripe TEST mode (card 4242 4242 4242 4242). */
export async function createCheckoutSession(input: CheckoutInput): Promise<{ id: string; url: string; testMode: boolean } | null> {
  const sk = process.env.STRIPE_SECRET_KEY;
  if (sk) {
    try {
      const f = new URLSearchParams();
      f.set("mode", "payment");
      f.set("success_url", input.successUrl);
      f.set("cancel_url", input.cancelUrl);
      if (input.reference) f.set("client_reference_id", input.reference);
      input.items.forEach((it, i) => {
        f.set("line_items[" + i + "][quantity]", String(it.quantity));
        f.set("line_items[" + i + "][price_data][currency]", input.currency);
        f.set("line_items[" + i + "][price_data][unit_amount]", String(it.unitAmount));
        f.set("line_items[" + i + "][price_data][product_data][name]", it.name);
      });
      const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { Authorization: "Bearer " + sk, "Content-Type": "application/x-www-form-urlencoded" },
        body: f,
        signal: AbortSignal.timeout(20000),
      });
      const d: any = await r.json().catch(() => ({}));
      return r.ok && d.id && d.url ? { id: d.id, url: d.url, testMode: sk.startsWith("sk_test_") } : null;
    } catch {
      return null;
    }
  }
  if (gatewayConfigured()) {
    const r = await gw("/payments/checkout", input);
    return r.ok && r.data?.url && r.data?.id ? { id: r.data.id, url: r.data.url, testMode: true } : null;
  }
  return null;
}

/** True when the customer really paid this checkout session. Call it on the server before marking an order PAID. */
export async function isCheckoutPaid(id: string): Promise<boolean> {
  if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(id)) return false;
  const sk = process.env.STRIPE_SECRET_KEY;
  try {
    if (sk) {
      const r = await fetch("https://api.stripe.com/v1/checkout/sessions/" + id, { headers: { Authorization: "Bearer " + sk }, signal: AbortSignal.timeout(20000) });
      const d: any = await r.json().catch(() => ({}));
      return r.ok && d.payment_status === "paid";
    }
    if (gatewayConfigured()) {
      const r = await gw("/payments/status", { id });
      return r.ok && r.data?.paid === true;
    }
  } catch {}
  return false;
}
`;

const UPLOAD_ROUTE = `import { NextResponse } from "next/server";
import { forbidden, requireAdmin } from "@/lib/session";
import { clientIp, rateLimit, tooMany } from "@/lib/security";

// Admin image upload. The file type is read from the file's own bytes (never from the name or the browser's claim),
// SVG is refused (it can carry scripts), and the size is capped. The image is returned as a data address that is stored
// in the record. For a busy production site, store files in S3 / Cloudinary and return their address instead.
const MAX = 2 * 1024 * 1024;

function sniff(b: Uint8Array): string | null {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

export async function POST(req: Request) {
  try {
    const admin = await requireAdmin(req);
    if (!admin) return forbidden();
    const rl = rateLimit("upload:" + admin.id + ":" + clientIp(req), 40, 10 * 60 * 1000);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "No file was sent." }, { status: 400 });
    if (file.size > MAX) return NextResponse.json({ error: "The image is too large (2 MB at most)." }, { status: 413 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniff(bytes);
    if (!type) return NextResponse.json({ error: "Only PNG, JPG, WEBP or GIF images are allowed." }, { status: 415 });
    return NextResponse.json({ url: "data:" + type + ";base64," + Buffer.from(bytes).toString("base64") });
  } catch (e) {
    console.error("UPLOAD ERROR:", e);
    return NextResponse.json({ error: "Something went wrong." }, { status: 500 });
  }
}
`;

const CART_LIB = `"use client";
import { useSyncExternalStore } from "react";

// ONE shared cart for the whole site (kept in the browser, survives page changes and reloads).
// The server never trusts these prices: checkout sends only { productId, qty } and the server recomputes everything.
export type CartItem = { id: string; name: string; price: number; image?: string; qty: number; variant?: string };

const KEY = "cart:v1";
const EMPTY: CartItem[] = [];
let state: CartItem[] = EMPTY;
let loaded = false;
const subs = new Set<() => void>();

const sameLine = (a: { id: string; variant?: string }, b: { id: string; variant?: string }) =>
  a.id === b.id && (a.variant || "") === (b.variant || "");
const clampQty = (n: number) => Math.min(99, Math.max(1, Math.floor(Number.isFinite(n) ? n : 1)));
const isItem = (x: any): x is CartItem =>
  !!x && typeof x.id === "string" && typeof x.name === "string" && Number.isFinite(Number(x.price)) && Number.isFinite(Number(x.qty));

function read(): CartItem[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(isItem).map((i: CartItem) => ({ ...i, price: Number(i.price), qty: clampQty(Number(i.qty)) }))
      : [];
  } catch {
    return [];
  }
}

function emit() {
  subs.forEach((f) => f());
}

function ensureLoaded() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  state = read();
  try {
    window.addEventListener("storage", (e) => {
      if (e.key === KEY) {
        state = read();
        emit();
      }
    });
  } catch {}
}

function commit(next: CartItem[]) {
  state = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
  emit();
}

function subscribe(cb: () => void) {
  ensureLoaded();
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

function getSnapshot(): CartItem[] {
  ensureLoaded();
  return state;
}

export const cart = {
  add(item: Omit<CartItem, "qty">, qty = 1) {
    ensureLoaded();
    if (!item || !item.id || !Number.isFinite(Number(item.price))) return;
    const line: Omit<CartItem, "qty"> = { id: String(item.id), name: String(item.name || "Item"), price: Number(item.price), image: item.image, variant: item.variant };
    const found = state.find((i) => sameLine(i, line));
    commit(
      found
        ? state.map((i) => (sameLine(i, line) ? { ...i, ...line, qty: clampQty(i.qty + qty) } : i))
        : [...state, { ...line, qty: clampQty(qty) }]
    );
  },
  setQty(id: string, qty: number, variant?: string) {
    ensureLoaded();
    if (qty < 1) return cart.remove(id, variant);
    commit(state.map((i) => (sameLine(i, { id, variant }) ? { ...i, qty: clampQty(qty) } : i)));
  },
  remove(id: string, variant?: string) {
    ensureLoaded();
    commit(state.filter((i) => !sameLine(i, { id, variant })));
  },
  clear() {
    ensureLoaded();
    commit([]);
  },
};

export function useCart() {
  const items = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);
  const count = items.reduce((n, i) => n + i.qty, 0);
  const total = Math.round(items.reduce((s, i) => s + i.price * i.qty, 0) * 100) / 100;
  return { items, count, total, add: cart.add, setQty: cart.setQty, remove: cart.remove, clear: cart.clear };
}
`;

const SESSION_LIB = `import { SignJWT, jwtVerify } from "jose";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

// Secure login session: signed JWT in an httpOnly, sameSite=lax cookie (secure in production).
// Written by Build_Core, not by the AI. The role is ALWAYS re-read from the database.
export const COOKIE_NAME = "session";
const MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export type SessionUser = { id: string; email: string; name: string | null; role: string };

function secretKey(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to a random text of at least 32 characters.");
  return new TextEncoder().encode(s);
}

const cookieBase = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
});

export async function setSessionCookie<T extends NextResponse>(res: T, userId: string): Promise<T> {
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(MAX_AGE + "s")
    .sign(secretKey());
  res.cookies.set({ name: COOKIE_NAME, value: token, maxAge: MAX_AGE, ...cookieBase() });
  return res;
}

export function clearSessionCookie<T extends NextResponse>(res: T): T {
  res.cookies.set({ name: COOKIE_NAME, value: "", maxAge: 0, ...cookieBase() });
  return res;
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export async function getCurrentUser(req: Request): Promise<SessionUser | null> {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return null;
  const key = secretKey(); // a missing secret is a server mistake: fail loudly instead of treating everyone as signed out
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
    if (!payload.sub) return null;
    const u = await (db as any).user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, name: true, role: true, blockedAt: true },
    });
    if (!u || u.blockedAt) return null;
    return { id: u.id, email: u.email, name: u.name ?? null, role: String(u.role ?? "USER") };
  } catch {
    return null;
  }
}

export async function requireAdmin(req: Request): Promise<SessionUser | null> {
  const u = await getCurrentUser(req);
  return u && u.role === "ADMIN" ? u : null;
}

export const unauthorized = () => NextResponse.json({ error: "Please sign in." }, { status: 401 });
export const forbidden = () => NextResponse.json({ error: "You do not have access to this." }, { status: 403 });
`;

const SECURITY_LIB = `import { NextResponse } from "next/server";
import { createHash, randomBytes } from "crypto";
import bcrypt from "bcryptjs";

// Security helpers written by Build_Core (not by the AI).

// ---- rate limit (in memory, per server instance. Use Redis/Upstash for a limit shared by many instances) -------
const buckets = new Map<string, { n: number; reset: number }>();

export function rateLimit(key: string, max: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset <= now) {
    buckets.set(key, { n: 1, reset: now + windowMs });
    if (buckets.size > 10000) for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
    return { ok: true, retryAfter: 0 };
  }
  b.n += 1;
  return { ok: b.n <= max, retryAfter: Math.max(1, Math.ceil((b.reset - now) / 1000)) };
}

export function clientIp(req: Request): string {
  const xf = req.headers.get("x-forwarded-for");
  return (xf ? xf.split(",")[0].trim() : req.headers.get("x-real-ip") || "") || "unknown";
}

export const tooMany = (retryAfter: number) =>
  NextResponse.json(
    { error: "Too many attempts. Please wait a little and try again." },
    { status: 429, headers: { "Retry-After": String(retryAfter) } }
  );

// ---- CSRF: a browser request that changes data must come from this same site ------------------------------------
export function sameOrigin(req: Request): boolean {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

// ---- passwords ----------------------------------------------------------------------------------------------------
export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== "string") return "Password is required.";
  if (pw.length < 10) return "Password must be at least 10 characters.";
  if (new TextEncoder().encode(pw).length > 72) return "Password is too long (72 bytes at most).";
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return "Password must contain letters and numbers.";
  if (/^(password|12345678|qwerty|letmein)/i.test(pw)) return "That password is too easy to guess.";
  return null;
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);

let dummyHash: Promise<string> | null = null;
/** Takes the same time whether the user exists or not (pass null when there is no user). */
export async function verifyPassword(pw: string, hash: string | null | undefined): Promise<boolean> {
  dummyHash = dummyHash || bcrypt.hash("not-a-real-password", 12);
  const ok = await bcrypt.compare(pw, hash || (await dummyHash));
  return !!hash && ok;
}

// ---- tokens (password reset, invites) -----------------------------------------------------------------------------
export const newToken = () => randomBytes(32).toString("hex");
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

// ---- redirects: only a path on this site, never another site -------------------------------------------------------
export function safeRedirect(path: unknown, fallback = "/dashboard"): string {
  if (typeof path !== "string") return fallback;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\\\") || /[\\r\\n]/.test(path)) return fallback;
  return path;
}
`;

const SESSION_EXPORTS = ["COOKIE_NAME", "SessionUser", "setSessionCookie", "clearSessionCookie", "getCurrentUser", "requireAdmin", "unauthorized", "forbidden"];
const GATEWAY_EXPORTS = ["gatewayConfigured", "sendEmail", "askAI", "createCheckoutSession", "isCheckoutPaid", "EmailResult", "CheckoutInput"];
const SECURITY_EXPORTS = ["rateLimit", "clientIp", "tooMany", "sameOrigin", "passwordProblem", "hashPassword", "verifyPassword", "newToken", "hashToken", "safeRedirect"];

const AUTH_PAGE_RE = /(^|\/)app\/(login|register|signup|sign-in|sign-up|forgot-password|reset-password|admin\/login)\/page\.(tsx|jsx)$/;

/** Puts <AuthShell> around an auth page that does not have it (a normal default-export function page). */
function wrapAuthPage(content: string): string {
  if (/AuthShell/.test(content)) return content;
  const m = content.match(/export\s+default\s+(async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/);
  if (!m || m[1]) return content; // unusual shape: the checks will report it for the repair pass
  const inner = `${m[2]}Inner`;
  let out = content.replace(m[0], `function ${inner}(`);
  const importLine = `import AuthShell from "@/components/AuthShell";`;
  const directive = out.match(/^\s*(["'])use client\1;?[ \t]*\r?\n/);
  out = directive ? `${directive[0]}${importLine}\n${out.slice(directive[0].length)}` : `${importLine}\n${out}`;
  return `${out.trimEnd()}\n\nexport default function AuthPageWithShell() {\n  return (\n    <AuthShell>\n      <${inner} />\n    </AuthShell>\n  );\n}\n`;
}

const PAGE_RE = /(^|\/)app\/(.+\/)?page\.(tsx|jsx)$/;

/**
 * Next.js 15 refuses to BUILD a page that calls useSearchParams() outside a <Suspense> boundary ("useSearchParams() should be
 * wrapped in a suspense boundary at page ..."). Every site has /reset-password (it reads the link's token that way), and the AI
 * often puts <Suspense> INSIDE the component that calls the hook, which does not count. So the platform wraps such a page itself:
 * the page function stays as it is (no longer the default export) and a new default export renders it inside <Suspense>. A second
 * <Suspense> around a correct one is harmless. Safe to run more than once (the wrapper's name ends in WithSuspense).
 */
export function wrapSearchParamsPage(content: string): string {
  if (!/\buseSearchParams\s*\(/.test(content) || /WithSuspense\b/.test(content)) return content;
  let out = content;
  let name: string;
  let hasProps: boolean;
  const fn = out.match(/export\s+default\s+(async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(\s*(\)?)/);
  const named = out.match(/^export\s+default\s+([A-Za-z0-9_$]+)\s*;?\s*$/m);
  if (fn) {
    if (fn[1]) return content; // an async page is reported by the checks (pages must be client components)
    name = fn[2];
    hasProps = !fn[3];
    out = out.replace(/export\s+default\s+function\s+/, "function ");
  } else if (named) {
    name = named[1];
    // "function Page() {...}" or "const Page = () => ..." takes no props; anything else passes them through
    const esc = name.replace(/\$/g, "\\$");
    const noProps = new RegExp(`(function\\s+${esc}\\s*\\(\\s*\\)|(const|let|var)\\s+${esc}\\s*(:[^=]+)?=\\s*(async\\s*)?(function\\s*)?\\(\\s*\\))`);
    const declared = new RegExp(`(function\\s+${esc}\\s*\\(|(const|let|var)\\s+${esc}\\b)`);
    if (!declared.test(out)) return content; // imported from elsewhere: leave it to the Fixer
    hasProps = !noProps.test(out);
    out = out.replace(named[0], "");
  } else return content; // an unusual shape: the Fixer has rule 5 for it
  if (!/\bimport\s*\{[^}]*\bSuspense\b[^}]*\}\s*from\s*["']react["']/.test(out)) {
    const importLine = `import { Suspense } from "react";`;
    const directive = out.match(/^\s*(["'])use client\1;?[ \t]*\r?\n/);
    out = directive ? `${directive[0]}${importLine}\n${out.slice(directive[0].length)}` : `${importLine}\n${out}`;
  }
  const wrapper = hasProps
    ? `export default function ${name}WithSuspense(props: Parameters<typeof ${name}>[0]) {\n  return (\n    <Suspense fallback={null}>\n      <${name} {...props} />\n    </Suspense>\n  );\n}\n`
    : `export default function ${name}WithSuspense() {\n  return (\n    <Suspense fallback={null}>\n      <${name} />\n    </Suspense>\n  );\n}\n`;
  return `${out.trimEnd()}\n\n${wrapper}`;
}

/** Adds the provided frontend files and wraps the auth pages. Safe to run more than once. */
export function applyQualityFrontend(frontend: string, commerce: boolean): string {
  const files = parseFiles(frontend, "app/page.tsx");
  if (!files.length) return frontend;
  const next: GenFile[] = files
    .map((f) => (AUTH_PAGE_RE.test(f.path) ? { ...f, content: wrapAuthPage(f.content) } : f))
    .map((f) => (PAGE_RE.test(f.path) ? { ...f, content: wrapSearchParamsPage(f.content) } : f));
  const uses = (re: RegExp) => next.some((f) => re.test(f.content));
  const hasAuthPages = next.some((f) => AUTH_PAGE_RE.test(f.path));
  // The provided files always win over an AI-written file with the same name (the AI is told not to write them).
  const put = (path: string, content: string) => {
    const i = next.findIndex((f) => f.path === path);
    if (i >= 0) next[i] = { path, content };
    else next.push({ path, content });
  };
  if (hasAuthPages || uses(/@\/components\/AuthShell/)) put("components/AuthShell.tsx", AUTH_SHELL);
  if (commerce || uses(/@\/lib\/cart/)) put("lib/cart.ts", CART_LIB);
  put("components/admin/ImageUpload.tsx", IMAGE_UPLOAD);
  return serializeFiles(next);
}

/** Always writes the secure session + security helpers (the backend agent is told not to write them). */
export function applyQualityBackend(backend: string): string {
  const files = parseFiles(backend, "app/api/route.ts");
  if (!files.length) return backend;
  const next = files.filter((f) => f.path !== "lib/session.ts" && f.path !== "lib/security.ts" && f.path !== "lib/gateway.ts");
  const rest = next.filter((f) => f.path !== "app/api/upload/route.ts" && f.path !== "lib/gateway.ts");
  rest.push(
    { path: "lib/session.ts", content: SESSION_LIB },
    { path: "lib/security.ts", content: SECURITY_LIB },
    { path: "app/api/upload/route.ts", content: UPLOAD_ROUTE },
    { path: "lib/gateway.ts", content: GATEWAY_LIB }
  );
  return serializeFiles(rest);
}

// ---------------------------------------------------------------------------------------------------------------
// 3. CHECKS (plain code, no AI)
// ---------------------------------------------------------------------------------------------------------------

export type QualityIssue = { file: string; message: string };
export type QualityReport = { frontend: QualityIssue[]; backend: QualityIssue[] };

const pageRoutes = (files: GenFile[]): RegExp[] =>
  files
    .map((f) => f.path.match(/(?:^|\/)app\/(.*?)\/?page\.(?:tsx|jsx)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => {
      const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
      const body = segs.map((s) => (/^\[\[?\.\.\./.test(s) ? ".+" : /^\[.+\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/");
      return new RegExp(`^/${body}$`, "i");
    });

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

export function qualityIssues(frontend: string, backend: string, commerce: boolean): QualityReport {
  // The integration blocks' files (lib/blocks) are written by code, tested on their own and never changed by the AI: they are not
  // inspected here (a finding there could only cost a repair round that is not allowed to touch them).
  const owned = new Set([...blockProtectedPaths(), ...designProtectedPaths()]); // and the design system's components
  const fe = parseFiles(frontend, "app/page.tsx").filter((f) => !owned.has(f.path));
  const be = parseFiles(backend, "app/api/route.ts").filter((f) => !owned.has(f.path));
  const out: QualityReport = { frontend: [], backend: [] };
  const f = (file: string, message: string) => out.frontend.push({ file, message });
  const b = (file: string, message: string) => out.backend.push({ file, message });

  // ----- frontend -----
  const routes = pageRoutes(fe);
  const hasPage = (p: string) => routes.some((r) => r.test(p));
  for (const file of fe) {
    const code = strip(file.content);
    const isTsx = /\.(tsx|jsx)$/.test(file.path);
    if (AUTH_PAGE_RE.test(file.path) && !/AuthShell/.test(code)) {
      f(file.path, 'Auth page is not wrapped in <AuthShell> (import AuthShell from "@/components/AuthShell"), so it has no Back / Close buttons.');
    }
    if (!isTsx) continue;
    if (/export\s+default\s+async\s+function|from\s+["']next\/headers["']|["']use server["']/.test(code)) {
      f(file.path, 'Async server component / next/headers / "use server". Make it a client component: "use client", a normal function, data loaded in useEffect.');
    }
    if (/dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\(|\beval\(|new Function\(/.test(code)) {
      f(file.path, "Uses dangerouslySetInnerHTML / innerHTML / eval (XSS risk). Render the value as normal React text.");
    }
    if (/localStorage\.setItem\(\s*["'`][^"'`]*(token|jwt|auth|session|password|secret)/i.test(code)) {
      f(file.path, "Stores a token/password/session in localStorage. The login cookie is httpOnly and set by the server; remove this.");
    }
    if (/<a\b[^>]*target=["']_blank["'](?![^>]*rel=)/.test(code)) {
      f(file.path, 'target="_blank" link without rel="noopener noreferrer".');
    }
    if (/href=["'](#|)["']/.test(code)) f(file.path, 'Dead link: href="#" or empty href. Link to a real page or use a button with onClick.');
    const deadButton = code.match(/<button\b(?![^>]*(onClick|type=|disabled|\{\.\.\.))[^>]*>/);
    if (deadButton) f(file.path, `Button that does nothing (no onClick and no type): ${deadButton[0].slice(0, 80)}`);
    if (/fixed\s+inset-0/.test(code) && !/Escape/.test(code) && !/AuthShell/.test(file.content) && !/^components\/AuthShell/.test(file.path)) {
      f(file.path, "Overlay/modal (fixed inset-0) without Esc-to-close. Every modal needs an X button, Esc and backdrop click.");
    }
    if (/fixed\s+inset-0/.test(code) && !/(\bX\b|aria-label=["'][^"']*(close|dismiss))/i.test(code)) {
      f(file.path, "Overlay/modal (fixed inset-0) without a visible X close button (aria-label=\"Close\").");
    }
    // links to pages that do not exist in this build
    const targets = new Set<string>();
    for (const m of code.matchAll(/\bhref=\{?\s*["'](\/[^"'#?\s]*)/g)) targets.add(m[1]);
    for (const m of code.matchAll(/\b(?:router\.(?:push|replace)|redirect)\(\s*["'](\/[^"'#?\s]*)/g)) targets.add(m[1]);
    const missing = [...targets].filter(
      (t) => !t.includes("${") && !/^\/(api|_next)(\/|$)/.test(t) && !/\.[a-z0-9]{2,5}$/i.test(t) && t !== "/" && !hasPage(t.replace(/\/+$/, ""))
    );
    if (missing.length) f(file.path, `Links to pages that do not exist in this build: ${missing.slice(0, 6).join(", ")}. Build the page or fix the link.`);
  }
  // admin content + media
  const adminPages = fe.filter((x) => /(^|\/)app\/admin\/.*page\.(tsx|jsx)$/.test(x.path));
  if (adminPages.length && !hasPage("/admin/content")) f("app/admin/content/page.tsx", "There is no /admin/content page (edits the site texts and images through GET /api/settings and PUT /api/admin/settings with ImageUpload).");
  for (const x of adminPages) {
    if (/image|photo|picture|thumbnail|banner|logo|avatar/i.test(strip(x.content)) && /<input|<form/.test(x.content) && !/ImageUpload/.test(x.content)) {
      f(x.path, 'Admin form with a picture field that does not use <ImageUpload> from "@/components/admin/ImageUpload", so the owner cannot upload an image.');
    }
  }
  if (commerce) {
    const cartUsers = fe.filter((x) => /cart/i.test(x.path) || /\badd(ed)?\s*to\s*cart\b/i.test(x.content));
    for (const x of cartUsers) {
      if (/useState<[^>]*(Cart|cart)/.test(x.content) || /const \[\s*cart(Items)?\s*,\s*setCart/.test(x.content)) {
        f(x.path, 'Keeps its own cart in useState. Use the shared store: import { useCart } from "@/lib/cart" so items stay everywhere.');
      }
    }
    if (!hasPage("/cart")) f("app/cart/page.tsx", "There is no /cart page. Build it with useCart(): every item, quantity stepper, remove, totals, empty state, checkout button.");
    if (!hasPage("/checkout")) f("app/checkout/page.tsx", "There is no /checkout page (sends only productId + qty to POST /api/orders).");
    for (const x of fe) {
      if (!/^lib\/cart\.ts$/.test(x.path) && /(CartProvider|CartContext|createContext[^;]*[Cc]art)/.test(x.content)) {
        f(x.path, 'Defines its own cart context/CartProvider. This crashes with "useCart must be used inside a CartProvider" (the provider is never mounted, e.g. in Live Preview). Delete it and use useCart from "@/lib/cart".');
      }
    }
    const addButtons = fe.filter((x) => /add\s*to\s*cart/i.test(x.content) && !/from\s+["']@\/lib\/cart["']/.test(x.content));
    for (const x of addButtons) f(x.path, 'Has an "Add to cart" button but does not use useCart() from "@/lib/cart", so the item will not appear in the cart.');
    const nav = fe.find((x) => /(^|\/)components\/Navbar\.tsx$/.test(x.path));
    if (nav && !/useCart/.test(nav.content)) f(nav.path, "Navbar has no cart icon with a live item-count badge (useCart().count linking to /cart).");
  }

  // ----- backend -----
  const authRoute = /(^|\/)app\/api\/auth\/(login|admin-login|register|forgot-password|reset-password)\/route\.ts$/;
  for (const file of be) {
    if (!/(^|\/)route\.ts$/.test(file.path)) continue;
    const code = strip(file.content);
    const writes = /export\s+(async\s+)?function\s+(POST|PATCH|PUT|DELETE)\b/.test(code);
    const isAuth = /\/api\/auth\//.test(file.path);
    const isAdmin = /(^|\/)app\/api\/admin\//.test(file.path);
    if (isAdmin && !/requireAdmin/.test(code)) b(file.path, "Admin route without requireAdmin(req) (anyone could call it).");
    if (!isAdmin && !isAuth && writes && !/getCurrentUser|requireAdmin/.test(code) && !/webhook|contact|public/i.test(file.path)) {
      b(file.path, "Route that changes data without checking the signed-in user (getCurrentUser).");
    }
    if (authRoute.test(file.path) && !/rateLimit\(/.test(code)) b(file.path, "Auth route without rateLimit() (brute force / spam risk).");
    if (writes && /req\.json\(\)|request\.json\(\)/.test(code) && !/\.(safeParse|parse)\(/.test(code)) b(file.path, "Reads a JSON body without validating it with zod.");
    if (/Math\.random\(/.test(code)) b(file.path, "Uses Math.random (predictable). Use newToken() from @/lib/security for anything security related.");
    if (/\$(queryRawUnsafe|executeRawUnsafe)/.test(code)) b(file.path, "Uses $queryRawUnsafe/$executeRawUnsafe (SQL injection risk). Use Prisma query methods.");
    if (/data:\s*(body|await req\.json\(\)|json)\b|data:\s*\{\s*\.\.\.(body|json)\b/.test(code)) b(file.path, "Passes the request body straight to prisma (mass assignment). Build data from validated fields explicitly.");
    if (/NextResponse\.json\([^)]*(error|e|err)\.(message|stack)/.test(code) || /error:\s*String\((e|err|error)\)/.test(code)) {
      b(file.path, "Sends error.message/stack to the client. Log it and return a generic error.");
    }
    if (/SESSION_SECRET\s*(\|\||\?\?)/.test(code) || /(secret|jwt)[A-Za-z_]*\s*=\s*["'][^"']{6,}["']/i.test(code)) b(file.path, "Fallback or hard-coded secret. Read secrets from process.env only.");
    if (/\.cookies\.set\(|cookies\(\)\.set\(|Set-Cookie/i.test(code)) b(file.path, "Sets a cookie by hand. Use setSessionCookie()/clearSessionCookie() from @/lib/session (httpOnly, secure, sameSite).");
    if (!isAuth && !isAdmin && /passwordHash/.test(code) && !/select:/.test(code)) b(file.path, "Touches passwordHash without an explicit select (it may be sent to the browser).");
    if (!isAdmin && !isAuth && !/webhook|public/i.test(file.path) && /\[[a-zA-Z]+\]/.test(file.path)) {
      const byIdOnly = /db\.\w+\.(findUnique|update|delete)\(\s*\{\s*where:\s*\{\s*id\b/.test(code);
      const hasOwner = /(userId|ownerId|authorId|patientId|doctorId|sellerId|customerId)/.test(code) || /role\s*===/.test(code);
      if (byIdOnly && !hasOwner) b(file.path, "Loads/changes a record by id only, with no owner check: another user could read or change it (IDOR). Add the owner to the where clause.");
    }
    if (commerce && /orders?\//.test(file.path) && /\b(body|data|parsed\.data)\.(price|total|amount|unitPrice)\b/.test(code)) {
      b(file.path, "Takes a price/total from the client. Load prices from the database and compute the total on the server.");
    }
  }
  const exportsOf = (path: string, list: string[]) => {
    for (const file of be) {
      for (const m of file.content.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@\/lib\/(session|security)["']/g)) {
        if (m[2] !== path) continue;
        const bad = m[1].split(",").map((s) => s.replace(/\btype\b/, "").split(/\s+as\s+/)[0].trim()).filter((n) => n && !list.includes(n));
        if (bad.length) b(file.path, `Imports ${bad.join(", ")} from @/lib/${path}, which does not export it. Available: ${list.join(", ")}.`);
      }
    }
  };
  exportsOf("session", SESSION_EXPORTS);
  exportsOf("security", SECURITY_EXPORTS);
  for (const file of be) {
    for (const m of file.content.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@\/lib\/gateway["']/g)) {
      const bad = m[1].split(",").map((x) => x.replace(/\btype\b/, "").split(/\s+as\s+/)[0].trim()).filter((n) => n && !GATEWAY_EXPORTS.includes(n));
      if (bad.length) b(file.path, `Imports ${bad.join(", ")} from @/lib/gateway, which does not export it. Available: ${GATEWAY_EXPORTS.join(", ")}.`);
    }
    const c2 = strip(file.content);
    if (/(route\.ts)$/.test(file.path) && /\b(sendEmail|askAI|createCheckoutSession)\(/.test(c2) && !/rateLimit\(/.test(c2)) {
      b(file.path, "Calls sendEmail / askAI / createCheckoutSession without rateLimit(). These are paid or limited services: rate limit the route.");
    }
  }
  return out;
}

export function qualityMarkdown(frontend: string, backend: string, commerce: boolean): { markdown: string; problems: number } {
  const q = qualityIssues(frontend, backend, commerce);
  const all = [...q.frontend.map((i) => ({ ...i, area: "UX/frontend" })), ...q.backend.map((i) => ({ ...i, area: "Security/backend" }))];
  if (!all.length) return { markdown: "- ✅ UX and security rules: Back/Close on auth pages, working links and buttons, secure session, rate limits, ownership checks and validation all pass.", problems: 0 };
  return { markdown: all.map((i) => `- ❌ [${i.area}] ${i.file}: ${i.message}`).join("\n"), problems: all.length };
}

// ---------------------------------------------------------------------------------------------------------------
// 4. AUTOMATIC REPAIR (one AI call per module, only for files that have findings)
// ---------------------------------------------------------------------------------------------------------------

export function repairPrompt(kind: "frontend" | "backend", blob: string, issues: QualityIssue[], contract: string): string {
  const defaultPath = kind === "frontend" ? "app/page.tsx" : "app/api/route.ts";
  const files = parseFiles(blob, defaultPath);
  const names = [...new Set(issues.map((i) => i.file))];
  const touched = files.filter((x) => names.includes(x.path));
  const rules = kind === "frontend" ? `${UX_RULES}\n${SECURITY_FRONTEND_RULES}` : `${BACKEND_PROVIDED}\n${SECURITY_BACKEND_RULES}`;
  return `You are a senior ${kind} engineer fixing quality and security findings in an EXISTING generated Next.js App Router + TypeScript + Tailwind + Prisma app. An automatic inspector found the problems listed below. Fix every one of them. Change nothing else; everything that works must keep working. Names, paths and JSON shapes must stay consistent with the CONTRACT.

FINDINGS:
${issues.map((i) => `- ${i.file}: ${i.message}`).join("\n")}
${rules}

CONTRACT:
${contract.slice(0, 30000)}

ALL FILE PATHS OF THIS MODULE: ${files.map((x) => x.path).join(", ")}

FILES TO FIX (current contents):
${serializeFiles(touched)}

If a finding says a page or file is missing, create it. OUTPUT FORMAT (strict): return ONLY the files you create or change, each as
=== FILE: <relative/path.ext> ===
<COMPLETE new contents of that file>
No markdown fences, no explanations.`;
}

/** Merges the files of a repair answer over the existing module; keeps the original when the answer is unusable. */
export function mergeRepair(blob: string, answer: string, defaultPath: string): string {
  if (!/^=== FILE: /m.test(answer)) return blob;
  const merged = new Map(parseFiles(blob, defaultPath).map((x) => [x.path, x]));
  for (const u of parseFiles(answer, defaultPath)) merged.set(u.path, u);
  return serializeFiles([...merged.values()]);
}

// ---------------------------------------------------------------------------------------------------------------
// 5. DEMO DATABASE for the Live Preview (temporary: lives only inside the preview, see lib/preview-demo.ts)
// ---------------------------------------------------------------------------------------------------------------

export const DEMO_FILE = "__preview__/demo.json";

export const demoDataPrompt = (contract: string) => `You are the data assistant of Agent 4 (the database agent). Using ONLY the contract below, write the TEMPORARY DEMO DATABASE that the Live Preview of this website uses, so the owner can test every page with realistic data before exporting.

Return ONLY one JSON object (no markdown, no comments) with exactly these keys:
{
  "shape": { "list": "array" | "resource" | "data" | "items", "item": "bare" | "resource" | "data" | "item" },
  "userRole": "<the role name of a normal signed-in user, for example USER, or PATIENT>",
  "extraAccounts": [ { "role": "<other role>", "name": "...", "email": "<role>@demo.test", "password": "<Role>@12345" } ],
  "collections": { "<resource>": [ { "id": "...", ... } ] },
  "settings": { "site.name": "...", "hero.title": "...", ... },
  "custom": { "/api/<path>": <JSON that endpoint returns> }
}
Rules:
- "shape" must match how SECTION 6 shows success JSON: list "array" when a list endpoint returns a bare array, "resource" when it returns { "<resource>": [...] }, otherwise the wrapper key ("data" or "items"); item "bare" when a single record is returned as is, "resource" when wrapped as { "<singular resource>": {...} }, otherwise the wrapper key.
- "extraAccounts" only for roles other than USER-like and ADMIN that SECTION 5 defines (for example DOCTOR, SELLER, TEACHER). Use [] when there are none. Never create users in "collections".
- "collections": one key per resource, named exactly like the resource segment in the /api/<resource> paths of SECTION 6 (lower case, usually plural, for example products, orders, categories, posts, appointments). Every row has a short string "id" (for example "p1"), a "createdAt" ISO date and EVERY field of its entity in SECTION 5 with realistic, specific values for THIS website (real-sounding names, descriptions, prices as plain numbers). 6 to 10 rows for the main resources, 3 to 5 for the others. Relation fields use ids that exist in the data. Records that belong to a signed-in person use userId "demo-user" (doctor-owned records use the matching extra account id "demo-<role lower case>"). Statuses use the enum values from SECTION 5.
- Pictures: use imageUrl values like https://picsum.photos/seed/<one-keyword-per-item>/800/600 with a different keyword for every item.
- "settings": the SiteSetting keys of the website (site.name, hero.title, hero.subtitle, hero.image, about.text, contact.email, contact.phone, contact.address, footer.text) filled with realistic texts for this website.
- "custom": only for GET endpoints of SECTION 6 that are not plain list/detail endpoints (statistics, dashboards, charts) and that are not /api/admin/stats-like totals; give the JSON they return, or {} when there are none.
- No placeholders, no lorem ipsum, no HTML. Keep the whole answer under about 14000 characters.

CONTRACT:
${contract.slice(0, 24000)}`;

/** Validates the answer of the demo-data call. Returns the JSON text to store, or null when it is not usable. */
export function parseDemoData(raw: string): string | null {
  try {
    const a = raw.indexOf("{");
    const b = raw.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    const data = JSON.parse(raw.slice(a, b + 1));
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const out: Record<string, unknown> = {};
    const shape = data.shape && typeof data.shape === "object" ? data.shape : {};
    out.shape = {
      list: typeof shape.list === "string" && /^[A-Za-z]{2,20}$/.test(shape.list) ? shape.list : "array",
      item: typeof shape.item === "string" && /^[A-Za-z]{2,20}$/.test(shape.item) ? shape.item : "bare",
    };
    if (typeof data.userRole === "string" && /^[A-Z_]{2,20}$/.test(data.userRole)) out.userRole = data.userRole;
    out.extraAccounts = (Array.isArray(data.extraAccounts) ? data.extraAccounts : [])
      .filter((x: any) => x && /^[A-Z_]{2,20}$/.test(String(x.role)) && x.role !== "ADMIN" && /^[^\s@]+@[^\s@]+$/.test(String(x.email)) && typeof x.password === "string")
      .slice(0, 3)
      .map((x: any) => ({ role: String(x.role), name: String(x.name || "").slice(0, 60), email: String(x.email).toLowerCase(), password: String(x.password).slice(0, 40) }));
    const cols: Record<string, unknown[]> = {};
    if (data.collections && typeof data.collections === "object") {
      for (const [k, v] of Object.entries(data.collections)) {
        if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && k !== "__proto__" && Array.isArray(v)) cols[k] = (v as unknown[]).filter((r) => r && typeof r === "object" && !Array.isArray(r)).slice(0, 40);
      }
    }
    out.collections = cols;
    const settings: Record<string, string> = {};
    if (data.settings && typeof data.settings === "object") {
      for (const [k, v] of Object.entries(data.settings)) if (/^[A-Za-z0-9_.-]{1,60}$/.test(k) && typeof v === "string") settings[k] = v.slice(0, 2000);
    }
    out.settings = settings;
    const custom: Record<string, unknown> = {};
    if (data.custom && typeof data.custom === "object") {
      for (const [k, v] of Object.entries(data.custom)) if (/^\/api\/[A-Za-z0-9/_-]{1,80}$/.test(k)) custom[k] = v;
    }
    out.custom = custom;
    if (!Object.keys(cols).length && !Object.keys(settings).length) return null;
    const text = JSON.stringify(out);
    return text.length > 200_000 ? null : text;
  } catch {
    return null;
  }
}

/** Stores the demo database as a hidden file of the frontend (used by the Live Preview, never exported). */
export function addDemoFile(frontend: string, demoJson: string | null): string {
  if (!demoJson) return frontend;
  const files = parseFiles(frontend, "app/page.tsx");
  if (!files.length) return frontend;
  const next = files.filter((f) => f.path !== DEMO_FILE);
  next.push({ path: DEMO_FILE, content: demoJson });
  return serializeFiles(next);
}

// ---------------------------------------------------------------------------------------------------------------
// 6. COMPLETENESS: every page of the contract (and the standard pages) must exist
// ---------------------------------------------------------------------------------------------------------------

export type MissingPage = { route: string; file: string };

const STANDARD_ROUTES = [
  "/", "/login", "/register", "/forgot-password", "/reset-password", "/admin/login", "/dashboard", "/profile", "/settings",
  "/admin", "/admin/users", "/admin/content", "/about", "/contact", "/privacy", "/terms",
];
const SHOP_ROUTES = ["/products", "/products/[id]", "/cart", "/checkout", "/orders", "/orders/[id]", "/admin/products", "/admin/orders"];

const cleanRoute = (raw: string): string | null => {
  let r = raw.trim().replace(/[`'"*]/g, "").split(/[?#\s]/)[0];
  if (!r.startsWith("/") || r.startsWith("/api") || r.includes("//") || r.length > 80) return null;
  r = r.replace(/\/\{([^}]+)\}/g, "/[$1]").replace(/\/:([A-Za-z0-9_]+)/g, "/[$1]").replace(/\/+$/, "");
  if (!/^\/[A-Za-z0-9_\-\/\[\]]*$/.test(r)) return null;
  return r === "" ? "/" : r;
};

/** Every page route that SRS section 7 lists, plus the standard pages (and the shop pages for shops). */
export function expectedRoutes(contract: string, commerce: boolean, extra: readonly string[] = []): string[] {
  // extra: the pages of the industry template (lib/industries)
  const out = new Set<string>([...STANDARD_ROUTES, ...(commerce ? SHOP_ROUTES : []), ...extra]);
  const start = contract.search(/^#{1,3}\s*7[.\s]/m);
  if (start >= 0) {
    const rest = contract.slice(start);
    const end = rest.slice(5).search(/^#{1,3}\s*8[.\s]/m);
    const section = end >= 0 ? rest.slice(0, end + 5) : rest;
    for (const line of section.split("\n").slice(1)) {
      const t = line.trim();
      let cell = "";
      if (t.startsWith("|")) cell = (t.split("|")[1] || "").trim();
      else if (/^([-*]|\d+\.)\s/.test(t)) cell = (t.match(/`(\/[^`]*)`/)?.[1] || t.replace(/^([-*]|\d+\.)\s+/, "").split(/\s/)[0]);
      if (!cell) continue;
      const r = cleanRoute(cell);
      if (r) out.add(r);
    }
  }
  return [...out].slice(0, 90);
}

/** Pages that the contract promises but the frontend does not have yet (also app/not-found.tsx). */
export function missingPages(contract: string, frontend: string, commerce: boolean, extra: readonly string[] = []): MissingPage[] {
  const files = parseFiles(frontend, "app/page.tsx");
  if (!files.length) return [];
  const routes = pageRoutes(files);
  const has = (r: string) => routes.some((re) => re.test(r.replace(/\[[^\]]+\]/g, "x")));
  const missing: MissingPage[] = [];
  for (const route of expectedRoutes(contract, commerce, extra)) {
    if (!has(route)) missing.push({ route, file: route === "/" ? "app/page.tsx" : `app${route}/page.tsx` });
  }
  if (!files.some((f) => /(^|\/)app\/not-found\.(tsx|jsx)$/.test(f.path))) missing.push({ route: "(404 page)", file: "app/not-found.tsx" });
  return missing;
}

/** Keeps only what a completion answer may add: the requested pages and NEW helper files (never rewrites existing files). */
export function mergeCompletion(blob: string, answer: string, wanted: MissingPage[]): string {
  if (!/^=== FILE: /m.test(answer)) return blob;
  const existing = parseFiles(blob, "app/page.tsx");
  const have = new Set(existing.map((f) => f.path));
  const want = new Set(wanted.map((m) => m.file));
  const next = [...existing];
  for (const f of parseFiles(answer, "app/page.tsx")) {
    if (f.path.startsWith("__preview__/") || f.path === "lib/cart.ts" || f.path === "components/AuthShell.tsx") continue;
    if (want.has(f.path) || !have.has(f.path)) {
      const i = next.findIndex((x) => x.path === f.path);
      if (i >= 0) next[i] = f;
      else next.push(f);
      have.add(f.path);
    }
  }
  return serializeFiles(next);
}