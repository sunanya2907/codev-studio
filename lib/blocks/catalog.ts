// Integration blocks (Phase 3): payments (Razorpay + Stripe with webhooks), notifications + email templates, file uploads, maps and
// Google login for the websites Build_Core GENERATES.
//
// A block is real, tested code (blocks/<block>/..., copied into lib/blocks/sources.ts by scripts/sync-blocks.mjs) that is written into
// a generated project BY CODE, never by the AI. The AI is only told the block exists and how to use it (rules per agent), the Prisma
// models it needs are added to the schema by code, and the Fixer may not change the block's files (lib/project.ts). So a payment
// webhook or a Google sign-in is never re-invented, half-remembered or "fixed" into something insecure.
//
// Pure module (no "server-only", no database): the pipeline, the customize route, the project assembly and the tests all use it.
// The catalogue holds no file contents (those are in lib/blocks/sources.ts, used by lib/blocks/index.ts), so lib/project.ts can use it
// in the browser without shipping every block to the editor.
import { parseFiles } from "@/lib/files";

export type BlockId = "payments" | "notifications" | "uploads" | "maps" | "business-info" | "google-login";
export type BlockAgent = "contract" | "frontend" | "backend" | "database";
export type BlockEnv = { name: string; about: string; required?: boolean };

export type Block = {
  id: BlockId;
  title: string;
  /** an idea or a contract that matches needs this block */
  detect: RegExp;
  /** paths (inside BLOCK_SOURCES[id]) written into the frontend part / the backend part of the project */
  frontend: string[];
  backend: string[];
  /** the AI may write its own version of these (it is then kept); every other block file is owned by Build_Core */
  replaceable: string[];
  /** Prisma models the block needs (added to the schema by code) */
  models: string;
  /** fields the block needs on the User model: [name, full field line] */
  userFields: [string, string][];
  rules: Record<BlockAgent, string>;
  env: BlockEnv[];
  /** a section of INTEGRATIONS.md, the owner's setup guide */
  setup: string;
};

const PAYMENT_MODELS = `model Payment {
  id                String    @id @default(cuid())
  userId            String?
  reference         String
  provider          String
  providerRef       String    @unique
  providerPaymentId String?
  amount            Int
  currency          String
  status            String    @default("CREATED")
  paidAt            DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  @@index([reference])
  @@index([userId])
}`;

const NOTIFICATION_MODELS = `model Notification {
  id        String    @id @default(cuid())
  userId    String
  type      String
  title     String
  body      String
  link      String?
  readAt    DateTime?
  createdAt DateTime  @default(now())

  @@index([userId, readAt])
  @@index([userId, createdAt])
}`;

const UPLOAD_MODELS = `model Upload {
  id        String   @id @default(cuid())
  ownerId   String
  name      String
  mime      String
  size      Int
  data      Bytes
  public    Boolean  @default(false)
  createdAt DateTime @default(now())

  @@index([ownerId, createdAt])
}`;

export const BLOCKS: readonly Block[] = [
  {
    id: "payments",
    title: "Online payments (Razorpay, Stripe)",
    detect:
      /\b(pay|pays|payment|payments|paying|pay online|checkout|razorpay|stripe|upi|purchases?|subscriptions?|donate|donations?|e-?commerce|online (?:store|shop|orders?)|shop|cart|sell|marketplace|fees? online|book(?:ing)? and pay|advance payment|deposit)\b/i,
    frontend: ["components/PayButton.tsx", "lib/pay-client.ts", "lib/payment-types.ts"],
    backend: [
      "lib/payments.ts",
      "lib/payment-signatures.ts",
      "lib/payment-types.ts",
      "lib/payment-hooks.ts",
      "app/api/payments/razorpay/verify/route.ts",
      "app/api/payments/confirm/route.ts",
      "app/api/payments/[id]/route.ts",
      "app/api/webhooks/razorpay/route.ts",
      "app/api/webhooks/stripe/route.ts",
    ],
    replaceable: ["lib/payment-hooks.ts"],
    models: PAYMENT_MODELS,
    userFields: [],
    rules: {
      contract: `
PAYMENTS ARE PROVIDED BY CODE (Razorpay and Stripe, already tested): a Payment table exists, do NOT put it in section 5. Things people pay for (orders, bookings, fees ...) keep their own status field (PENDING, then PAID) and a total in the smallest currency unit (paise) or Decimal. These endpoints exist and must NOT be listed in section 6: POST /api/payments/razorpay/verify, POST /api/payments/confirm, GET /api/payments/[id], POST /api/webhooks/razorpay, POST /api/webhooks/stripe. Add POST /api/<things>/[id]/pay (owner only, returns { payment }) for each thing that is paid online.`,
      frontend: `
PAYMENTS (provided by code, do NOT write components/PayButton.tsx, lib/pay-client.ts or lib/payment-types.ts):
- The detail page of a thing that is paid for (for example /orders/[id]) shows a "Pay now" area while its status is PENDING: it POSTs /api/<things>/<id>/pay and renders the answer with import PayButton from "@/components/PayButton"; <PayButton payment={data.payment} onPaid={reload} /> (PayButton itself shows "online payment is not set up" when payment is null, opens Razorpay's popup or the payment page, and shows test-mode hints).
- On that same page: import { confirmPaymentFromUrl } from "@/lib/pay-client"; and in useEffect call confirmPaymentFromUrl().then(reload) once, so a customer coming back from the payment page sees PAID at once.
- Checkout still works without online payment: after the server created the order, clear the cart and go to /orders/<id> (the Pay now area is there).`,
      backend: `
PAYMENTS (provided by code and already tested; do NOT write lib/payments.ts, lib/payment-signatures.ts, lib/payment-types.ts or anything under app/api/payments/ and app/api/webhooks/, and never call Razorpay or Stripe yourself):
- import { startPayment, siteOrigin } from "@/lib/payments";
- POST /api/<things>/[id]/pay (signed-in owner only; 404 for anyone else; 409 when the status is not PENDING): load the record with its total FROM THE DATABASE and return { payment: await startPayment({ reference: "<thing>:" + record.id, amount: <integer in the smallest unit: paise for INR; for Decimal rupees use Math.round(Number(total) * 100)>, currency: "INR", description: "<Thing> " + record.id, userId: user.id, customer: { name: user.name, email: user.email }, origin: siteOrigin(req), returnPath: "/<things>/" + record.id }) }. payment is null when no provider is set up (the page then offers pay on delivery / at the counter). Call rateLimit() first.
- The record becomes PAID automatically through lib/payment-hooks.ts, which handles "order:<id>" (an Order with status PENDING becomes PAID). For anything else people pay for (bookings, enrollments, memberships ...) write lib/payment-hooks.ts yourself: export async function onPaymentPaid(p: { id: string; reference: string; amount: number; currency: string; userId: string | null; provider: string }): Promise<void>, which splits p.reference at the first ":" and runs db.<model>.updateMany({ where: { id, status: "PENDING" }, data: { status: "PAID" } }) (it must be safe to run twice).
- NEVER set a status to PAID anywhere else, and never because of something the browser sent (a query parameter, a body field, a redirect). Admin routes may set PAID by hand only for cash / pay-on-delivery, or for a UPI transfer the owner has seen in the bank account or UPI app.`,
      database: `
PAYMENTS: do NOT define a Payment model (it is added by code). Do not add relation fields to Payment; a payment points to your record through a text reference such as "order:<id>". Things that are paid for need a status field with PENDING and PAID.`,
    },
    env: [
      { name: "RAZORPAY_KEY_ID", about: "Razorpay key id (Dashboard -> Account & Settings -> API Keys). rzp_test_... for testing." },
      { name: "RAZORPAY_KEY_SECRET", about: "Razorpay key secret (shown once when you create the key)." },
      { name: "RAZORPAY_WEBHOOK_SECRET", about: "The secret you type when you add the webhook (see below)." },
      { name: "STRIPE_SECRET_KEY", about: "Stripe secret key (sk_test_... for testing). Used when Razorpay is not set up, or with PAYMENT_PROVIDER=stripe." },
      { name: "STRIPE_WEBHOOK_SECRET", about: "Stripe webhook signing secret (whsec_...)." },
      { name: "PAYMENT_PROVIDER", about: "Optional: razorpay or stripe, when both are set up." },
      { name: "NEXT_PUBLIC_SITE_NAME", about: "Optional: the name shown in Razorpay's payment window and in emails." },
    ],
    setup: `## Online payments

Customers pay with **Razorpay** (UPI, cards, netbanking, wallets) or **Stripe** (cards). Without your own keys the Build_Core trial
gateway is used (Stripe TEST mode, card 4242 4242 4242 4242), until it expires.

1. Razorpay: create API keys in the Razorpay Dashboard and set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.
2. Add a webhook: Dashboard -> Account & Settings -> Webhooks -> URL \`https://<your-site>/api/webhooks/razorpay\`, events
   \`payment.captured\`, \`order.paid\`, \`payment.failed\`, and a secret of your choice; put the same secret in RAZORPAY_WEBHOOK_SECRET.
3. Or Stripe: set STRIPE_SECRET_KEY, add the webhook \`https://<your-site>/api/webhooks/stripe\` with the events
   \`checkout.session.completed\`, \`checkout.session.async_payment_succeeded\`, \`checkout.session.async_payment_failed\`,
   \`checkout.session.expired\`, and set STRIPE_WEBHOOK_SECRET.
4. Test with test keys first. An order becomes PAID only after Razorpay or Stripe confirmed the payment (signature, webhook or a
   direct check), never because the browser says so, and only once even if a webhook arrives twice.

What happens after a payment is in \`lib/payment-hooks.ts\` (by default: an order goes from PENDING to PAID).`,
  },
  {
    id: "notifications",
    title: "Notifications and emails",
    detect: /\b(notif\w*|alerts?|remind\w*|bookings?|appointments?|orders|order (?:status|tracking|updates?)|place (?:an )?order|reservations?|status updates?|inbox)\b/i,
    frontend: ["components/NotificationBell.tsx"],
    backend: ["lib/notify.ts", "lib/email-templates.ts", "app/api/notifications/route.ts", "app/api/notifications/read/route.ts"],
    replaceable: [],
    models: NOTIFICATION_MODELS,
    userFields: [],
    rules: {
      contract: `
NOTIFICATIONS ARE PROVIDED BY CODE: a Notification table and GET /api/notifications, POST /api/notifications/read exist, do NOT put them in sections 5 and 6. In section 3, say which events notify whom (for example "order shipped -> the customer, in the app and by email"; "new order -> every admin").`,
      frontend: `
NOTIFICATIONS (provided by code, do NOT write components/NotificationBell.tsx): import NotificationBell from "@/components/NotificationBell"; and render <NotificationBell /> in the Navbar, next to the account links (it hides itself for visitors and keeps its unread count up to date).`,
      backend: `
NOTIFICATIONS AND EMAILS (provided by code, do NOT write lib/notify.ts, lib/email-templates.ts or app/api/notifications/**):
- import { notify, notifyAdmins } from "@/lib/notify"; await notify(userId, { type: "order", title: "Order shipped", body: "Your order is on its way.", link: "/orders/" + id, email: true }) for the events the SRS names (placed, paid, shipped, confirmed, cancelled, replied ...); await notifyAdmins({ type, title, body, link: "/admin/..." }) for new orders, bookings and contact messages. Both never throw.
- import { sendTemplate } from "@/lib/email-templates"; await sendTemplate(email, "password-reset", { name, link: origin + "/reset-password?token=" + token }) for the reset link (also "welcome", "order-confirmation" with { orderId, total, link }, "booking-confirmation" with { when, link }). It never throws. Keep the same generic API answer whether the email was delivered or not.`,
      database: `
NOTIFICATIONS: do NOT define a Notification model (it is added by code).`,
    },
    env: [
      { name: "RESEND_API_KEY", about: "Optional: Resend API key for sending emails from your own domain." },
      { name: "MAIL_FROM", about: 'Optional: the sender, e.g. "Shop <no-reply@yourdomain.com>" (a domain verified in Resend).' },
    ],
    setup: `## Notifications and emails

Signed-in users see a bell with their notifications (\`components/NotificationBell.tsx\`); important events can also send an email
(\`lib/notify.ts\`, \`lib/email-templates.ts\`). Emails go through Resend when RESEND_API_KEY and MAIL_FROM are set, otherwise through
the Build_Core trial gateway (which only delivers to the Build_Core account owner).`,
  },
  {
    id: "uploads",
    title: "File uploads",
    detect: /\b(upload\w*|attach\w*|documents?|resumes?|cv|prescriptions?|certificates?|kyc|id proof|assignments?|portfolio files)\b/i,
    frontend: ["components/FileUpload.tsx"],
    backend: ["lib/file-check.ts", "app/api/files/route.ts", "app/api/files/[id]/route.ts"],
    replaceable: [],
    models: UPLOAD_MODELS,
    userFields: [],
    rules: {
      contract: `
FILE UPLOADS ARE PROVIDED BY CODE: an Upload table and POST /api/files, GET /api/files, GET and DELETE /api/files/[id] exist, do NOT put them in sections 5 and 6. Records that need a file keep its id in a text field (for example prescriptionFileId).`,
      frontend: `
FILE UPLOADS (provided by code, do NOT write components/FileUpload.tsx): import FileUpload from "@/components/FileUpload"; <FileUpload label="Upload your document" onUploaded={(f) => setForm({ ...form, documentFileId: f.id })} /> for signed-in users; link a stored file as <a href={"/api/files/" + id} target="_blank" rel="noopener noreferrer">. (Admin images of products, posts and banners keep using ImageUpload.)`,
      backend: `
FILE UPLOADS (provided by code, do NOT write lib/file-check.ts or app/api/files/**): signed-in users upload with POST /api/files and get { file: { id, name, mime, size, url } }; only the owner and admins can open GET /api/files/<id>. Your records store the file id in a String? field. When a request names a file id, check it belongs to the signed-in user first: const f = await db.upload.findFirst({ where: { id: fileId, ownerId: user.id }, select: { id: true } }); if (!f) return 404. Admins may use any file.`,
      database: `
FILE UPLOADS: do NOT define an Upload model (it is added by code). Fields that point to an uploaded file are String? holding its id, without a relation.`,
    },
    env: [
      { name: "UPLOAD_MAX_MB", about: "Optional: largest file in MB (default 5, at most 7)." },
      { name: "UPLOAD_MAX_FILES_PER_USER", about: "Optional: files per user (default 100)." },
      { name: "UPLOAD_MAX_TOTAL_MB", about: "Optional: storage per user in MB (default 100)." },
    ],
    setup: `## File uploads

Signed-in users can upload PDF, Word, Excel, PowerPoint, images, TXT and CSV files (\`components/FileUpload.tsx\`, \`/api/files\`).
The type is checked from the file's own bytes, sizes and a per-user quota are limited, and private files open only for their owner
and administrators. Files are stored in the database, which suits small sites; for many or large files move them to S3 or Cloudinary.`,
  },
  {
    id: "maps",
    title: "Maps and directions",
    detect: /\b(maps?|location|locations|directions|find us|visit us|our address|branch(?:es)?|store locator|near me|nearby|clinic|hospital|restaurant|cafe|salon|spa|gym|hotel|showroom|venue|school|college|office address)\b/i,
    frontend: ["components/PlaceMap.tsx", "lib/maps.ts"],
    backend: [],
    replaceable: [],
    models: "",
    userFields: [],
    rules: {
      contract: `
MAP IS PROVIDED BY CODE: the contact (or location) page shows a map of the address with a "Get directions" button. The address and, optionally, latitude and longitude are site settings (contact.address, contact.lat, contact.lng) edited on /admin/content.`,
      frontend: `
MAP (provided by code, do NOT write components/PlaceMap.tsx or lib/maps.ts, never load the Google Maps JavaScript API or any map package): import PlaceMap from "@/components/PlaceMap"; on the contact page render <PlaceMap address={settings["contact.address"]} lat={settings["contact.lat"]} lng={settings["contact.lng"]} label={settings["site.name"]} /> with the values from GET /api/settings (it shows nothing until an address is set). /admin/content has inputs for contact.address, contact.lat and contact.lng (latitude and longitude are optional).`,
      backend: "",
      database: "",
    },
    env: [],
    setup: `## Map

The contact page shows a map and a "Get directions" button (\`components/PlaceMap.tsx\`). Enter the address on /admin/content; add the
latitude and longitude for an exact pin (right-click the place in Google Maps to copy them). No API key is needed.`,
  },
  {
    id: "business-info",
    title: "WhatsApp, call, opening hours and Google business data",
    detect: /\b(whats ?app|opening hours|business hours|open now|timings|google (?:business|my business|listing)|local business|small business|restaurants?|caf[eé]s?|coffee shop|bakery|bakeries|cake shop|sweet shop|mithai|dhaba|tiffin|caterers?|catering|cloud kitchen|tailor\w*|laundry|dry clean\w*|plumb(?:er|ers|ing)|electricians?|carpenters?|repair (?:shop|services?)|mechanic|garage|car wash|pest control|florist|optician)\b/i,
    frontend: ["lib/local-business.ts", "components/OpenNow.tsx", "components/HoursTable.tsx", "components/ContactBar.tsx", "components/BusinessJsonLd.tsx", "components/admin/HoursEditor.tsx"],
    backend: [],
    replaceable: [],
    models: "",
    userFields: [],
    rules: {
      contract: `
WHATSAPP, CALL, OPENING HOURS AND GOOGLE BUSINESS DATA ARE PROVIDED BY CODE, from site settings (no endpoints of their own, do not put them in section 6): contact.phone, contact.whatsapp (if it differs from the phone), contact.address, contact.lat, contact.lng, business.hours (the weekly opening hours), business.type (the kind of business for Google, e.g. Restaurant, Bakery, BeautySalon, Plumber), business.priceRange (e.g. ₹₹), business.reviewUrl (the business's "Write a review" link on Google) and, for food businesses, business.fssai (the FSSAI licence or registration number). All of them are edited on /admin/content.`,
      frontend: `
WHATSAPP, CALL, OPENING HOURS AND GOOGLE BUSINESS DATA (provided by code, do NOT write lib/local-business.ts, components/OpenNow.tsx, components/HoursTable.tsx, components/ContactBar.tsx, components/BusinessJsonLd.tsx or components/admin/HoursEditor.tsx). With s = the settings of GET /api/settings:
- every public page (not the admin pages) renders once, at the end: import ContactBar from "@/components/ContactBar"; <ContactBar phone={s["contact.phone"]} whatsapp={s["contact.whatsapp"]} address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} /> (Call, WhatsApp and Directions at the bottom of the phone screen; it hides what is not set). Put it in the shared public layout or footer component when the site has one.
- the home hero shows import OpenNow from "@/components/OpenNow"; <OpenNow hours={s["business.hours"]} /> next to the name, and buttons built with import { whatsappUrl, telUrl, directionsLink } from "@/lib/local-business": "Chat on WhatsApp" (href={whatsappUrl(s["contact.whatsapp"] || s["contact.phone"], "Hi, I found you on your website.")}, target="_blank" rel="noopener noreferrer") and "Call now" (href={telUrl(s["contact.phone"])}); leave out a button whose link is "".
- the home page and the contact page show import HoursTable from "@/components/HoursTable"; <HoursTable hours={s["business.hours"]} />.
- the home page renders import BusinessJsonLd from "@/components/BusinessJsonLd"; <BusinessJsonLd name={s["site.name"]} type={s["business.type"]} phone={s["contact.phone"]} address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} hours={s["business.hours"]} priceRange={s["business.priceRange"]} image={s["hero.image"]} url={process.env.NEXT_PUBLIC_APP_URL} />.
- a "Review us on Google" link (target="_blank" rel="noopener noreferrer") when s["business.reviewUrl"] starts with "https://"; for food businesses the footer shows "FSSAI Lic. No. " + s["business.fssai"] when it is set.
- /admin/content edits contact.whatsapp, business.type (a labelled select of BUSINESS_TYPES from "@/lib/local-business", label "Kind of business"), business.priceRange, business.reviewUrl, business.fssai and the weekly hours with import HoursEditor from "@/components/admin/HoursEditor"; <HoursEditor value={form["business.hours"] ?? ""} onChange={(v) => setForm({ ...form, "business.hours": v })} />.`,
      backend: `
WHATSAPP, CALL, OPENING HOURS (provided by code in the browser): PUT /api/admin/settings must accept the keys contact.whatsapp, business.hours (JSON text), business.type, business.priceRange, business.reviewUrl and business.fssai like every other key, and GET /api/settings returns them.`,
      database: "",
    },
    env: [],
    setup: `## WhatsApp, call and opening hours

The site shows Call, WhatsApp and Directions buttons (a bar at the bottom of the screen on phones), "Open now" and the weekly
opening hours, and tells Google your name, address, phone and hours (schema.org data on the home page). Fill them in on
/admin/content: phone, WhatsApp number (if different), address, opening hours, the kind of business and your Google review link.
Hours are in India time. Set NEXT_PUBLIC_APP_URL to the site's address so Google gets the right link.

Food businesses: enter your FSSAI licence or registration number so it is shown in the footer.`,
  },
  {
    id: "google-login",
    title: "Sign in with Google",
    detect: /\b(google (?:login|log ?in|sign[- ]?in|auth\w*|account)|(?:sign|log) ?in with google|continue with google|social login|oauth|one[- ]click login|gmail login)\b/i,
    frontend: ["components/GoogleButton.tsx"],
    backend: ["lib/google-oauth.ts", "app/api/auth/google/route.ts", "app/api/auth/google/callback/route.ts", "app/api/auth/google/status/route.ts"],
    replaceable: [],
    models: "",
    userFields: [["googleId", "googleId     String?   @unique"]],
    rules: {
      contract: `
SIGN IN WITH GOOGLE IS PROVIDED BY CODE: GET /api/auth/google, GET /api/auth/google/callback and GET /api/auth/google/status exist, do NOT put them in section 6. The User entity has googleId (text, optional, unique). Password login stays.`,
      frontend: `
SIGN IN WITH GOOGLE (provided by code, do NOT write components/GoogleButton.tsx): on /login and /register render import GoogleButton from "@/components/GoogleButton"; <GoogleButton next={next} /> above the form, followed by an "or" divider (the button hides itself when Google login is not set up and shows Google's error messages).`,
      backend: `
SIGN IN WITH GOOGLE (provided by code, do NOT write lib/google-oauth.ts or app/api/auth/google/**). User.googleId exists (added by code). Password login, register and reset keep working as before; a user created by Google has a random password and can set one with "Forgot password".`,
      database: `
SIGN IN WITH GOOGLE: the User model needs googleId String? @unique (it is added by code if you forget it). Every User field other than email, name and passwordHash must be optional or have a default, because Google sign-in creates users with only those.`,
    },
    env: [
      { name: "GOOGLE_CLIENT_ID", about: "OAuth client id (Google Cloud Console -> APIs & Services -> Credentials -> OAuth client ID, type Web application)." },
      { name: "GOOGLE_CLIENT_SECRET", about: "The client secret of that OAuth client." },
      { name: "NEXT_PUBLIC_APP_URL", about: "The public address of the site, e.g. https://shop.example.com (used for the redirect URI).", required: true },
    ],
    setup: `## Sign in with Google

1. Google Cloud Console -> APIs & Services -> OAuth consent screen: set it up (app name, support email).
2. Credentials -> Create credentials -> OAuth client ID -> Web application. Authorized redirect URI:
   \`<NEXT_PUBLIC_APP_URL>/api/auth/google/callback\` (for local testing also \`http://localhost:3000/api/auth/google/callback\`).
3. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. The "Continue with Google" button appears on /login and /register.

Only Google accounts with a verified email can sign in. An existing account with the same email is linked to Google.`,
  },
];

const byId = new Map(BLOCKS.map((b) => [b.id, b]));
export const blockById = (id: BlockId): Block => byId.get(id)!;

/** Every file a block writes, in the frontend or the backend part. */
const blockFiles = (b: Block) => [...new Set([...b.frontend, ...b.backend])];
const importName = (path: string) => "@/" + path.replace(/\.(tsx?|jsx?)$/, "");

/**
 * The blocks a build needs: those its idea / contract asks for, plus those its code already uses (so a later customization keeps a
 * block even when the words that selected it are gone). Order is stable (the order of BLOCKS).
 */
export function selectBlocks(text: string, ...code: string[]): Block[] {
  const blob = code.join("\n");
  return BLOCKS.filter((b) => b.detect.test(text) || blockFiles(b).some((p) => blob.includes("=== FILE: " + p + " ===") || blob.includes('"' + importName(p) + '"')));
}

export const blockIds = (blocks: readonly Block[]): BlockId[] => blocks.map((b) => b.id);

/**
 * THE selection rule, used by the build and by every customization so they agree: blocks the idea asks for, blocks the code already
 * uses, and payments for every shop (shop-ness comes from lib/quality.ts isCommerceText, passed in because this module must stay free
 * of server-only imports).
 */
// "pay on delivery, no online payment": the word "payment" must not bring in Razorpay and Stripe. Neither the idea's words nor
// "it is a shop" nor the shop template add the payments block then (code that already uses it keeps it).
export const NO_ONLINE_PAYMENT =
  /\b(no online payments?|without (?:any )?online payments?|no payment gateway|no (?:card|upi) payments?|pay(?:ment)? (?:on|at) (?:delivery|pickup|collection|the (?:shop|store|counter|door))|cash on (?:delivery|pickup|collection)|cod only|offline payments? only)\b/i;
export const noOnlinePayment = (idea: string): boolean => NO_ONLINE_PAYMENT.test(idea);
/** For Agent 1 when the person said there is no online payment. */
export const NO_ONLINE_PAYMENT_RULE = `

PAYMENT: the person said this business takes NO online payment. Orders are placed without paying online: payment on delivery or at pickup, as the idea says (store it as the order's paymentMethod, e.g. "CASH_ON_DELIVERY"); a new order is PENDING and the admin moves it on (for example CONFIRMED, READY, DELIVERED, CANCELLED). Never add a payment gateway, a card or UPI form, a "Pay now" button, a payments API or a PAID step that needs one.`;

export function blocksFor(o: { idea: string; shop?: boolean; code?: string[] }): Block[] {
  const picked = selectBlocks(o.idea, ...(o.code ?? []));
  if (noOnlinePayment(o.idea) && !selectBlocks("", ...(o.code ?? [])).some((b) => b.id === "payments")) return picked.filter((b) => b.id !== "payments");
  if (o.shop && !picked.some((b) => b.id === "payments")) return BLOCKS.filter((b) => b.id === "payments" || picked.includes(b));
  return picked;
}

/** The instructions an agent gets about the selected blocks (empty when none). */
export function blockRules(agent: BlockAgent, blocks: readonly Block[]): string {
  const parts = blocks.map((b) => b.rules[agent]).filter((r) => r.trim());
  if (!parts.length) return "";
  return `\n\nINTEGRATIONS PROVIDED BY CODE (tested building blocks: use them exactly as described, never write or replace their files):${parts.join("")}`;
}

/** Every file a block owns, for the Fixer's "do not touch" list (all blocks, selected or not). */
export function blockProtectedPaths(): Set<string> {
  const out = new Set<string>();
  for (const b of BLOCKS) for (const p of blockFiles(b)) if (!b.replaceable.includes(p)) out.add(p);
  out.add("INTEGRATIONS.md");
  return out;
}

/** The owner's setup guide for the selected blocks (written into the project as INTEGRATIONS.md). */
export function integrationsGuide(blocks: readonly Block[]): string {
  const env = blocks.flatMap((b) => b.env.map((e) => `| \`${e.name}\` | ${b.title} | ${e.required ? "required" : "optional"} | ${e.about} |`));
  return `# Integrations

This website includes ready-made, tested building blocks from Build_Core. Their files are owned by Build_Core: change them only if you
know what you are doing (they carry the security checks for payments, sign-in and files).

${env.length ? `| Setting (.env) | For | | What it is |\n| --- | --- | --- | --- |\n${[...new Set(env)].join("\n")}\n\n` : ""}${blocks.map((b) => b.setup).join("\n\n")}
`;
}

const MARK = "// ---- Added by Build_Core integration blocks (do not edit by hand) ----";
const modelNames = (models: string) => [...models.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
const modelRe = (name: string) => new RegExp(`^model\\s+${name}\\s*\\{[\\s\\S]*?^\\}[ \\t]*\\n?`, "m");

/**
 * Adds the selected blocks' Prisma models (replacing a model of the same name the AI may have written) and the fields they need on
 * User. Idempotent: running it twice gives the same schema.
 */
export function applyBlockSchema(schema: string, blocks: readonly Block[]): string {
  if (!blocks.length || !schema.trim()) return schema;
  let s = schema.replace(/\r\n/g, "\n");
  const models = blocks.map((b) => b.models).filter(Boolean);
  // remove what an earlier run (or the AI) put there, then append the blocks' models once
  const markAt = s.indexOf(MARK);
  if (markAt >= 0) s = s.slice(0, markAt);
  for (const name of BLOCKS.flatMap((b) => modelNames(b.models))) {
    while (modelRe(name).test(s)) s = s.replace(modelRe(name), "");
  }
  const fields = blocks.flatMap((b) => b.userFields);
  if (fields.length) {
    const user = /^model\s+User\s*\{([\s\S]*?)^\}/m.exec(s);
    if (user) {
      const missing = fields.filter(([name]) => !new RegExp(`^\\s*${name}\\s`, "m").test(user[1]));
      if (missing.length) {
        const end = user.index + user[0].length - 1; // the closing brace
        s = s.slice(0, end) + missing.map(([, line]) => `  ${line}\n`).join("") + s.slice(end);
      }
    }
  }
  s = s.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  return models.length ? `${s}\n${MARK}\n\n${models.join("\n\n")}\n` : s;
}

export type BlockIssue = { file: string; message: string };

/**
 * Plain-code checks that the AI used the blocks it was given (they drive the same repair pass as the quality checks): each finding
 * names the file to fix and what to do.
 */
export function blockIssues(frontend: string, backend: string, blocks: readonly Block[]): { frontend: BlockIssue[]; backend: BlockIssue[] } {
  const out = { frontend: [] as BlockIssue[], backend: [] as BlockIssue[] };
  if (!blocks.length) return out;
  const fe = parseFiles(frontend, "app/page.tsx");
  const be = parseFiles(backend, "app/api/route.ts");
  const owned = blockProtectedPaths();
  const ids = new Set(blockIds(blocks));
  const feUses = (name: string) => fe.some((f) => !owned.has(f.path) && f.content.includes(name));
  if (ids.has("payments")) {
    for (const f of be) {
      if (owned.has(f.path) || f.path === "lib/payment-hooks.ts" || /^app\/api\/admin\//.test(f.path)) continue;
      if (/status\s*:\s*["'`]PAID["'`]/.test(f.content)) {
        out.backend.push({ file: f.path, message: 'Sets a status to "PAID" itself. Only lib/payment-hooks.ts may do that, after the provider confirmed the payment (startPayment + PayButton do the rest).' });
      }
    }
  }
  if (ids.has("notifications") && fe.some((f) => /^components\/Navbar\.tsx$/.test(f.path)) && !feUses("@/components/NotificationBell")) {
    out.frontend.push({ file: "components/Navbar.tsx", message: 'The notification bell is missing: import NotificationBell from "@/components/NotificationBell" and render <NotificationBell /> next to the account links.' });
  }
  if (ids.has("google-login")) {
    for (const p of ["app/login/page.tsx", "app/register/page.tsx"]) {
      const f = fe.find((x) => x.path === p);
      if (f && !f.content.includes("@/components/GoogleButton")) out.frontend.push({ file: p, message: 'The "Continue with Google" button is missing: import GoogleButton from "@/components/GoogleButton" and render <GoogleButton next={next} /> above the form.' });
    }
  }
  if (ids.has("maps")) {
    const contact = fe.find((x) => /^app\/(contact|location|visit|find-us)\/page\.tsx$/.test(x.path));
    if (contact && !feUses("@/components/PlaceMap")) out.frontend.push({ file: contact.path, message: 'The map is missing: import PlaceMap from "@/components/PlaceMap" and render it with the contact.address / contact.lat / contact.lng settings.' });
  }
  return out;
}
