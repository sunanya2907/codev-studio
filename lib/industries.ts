// Industry templates (Phase 3): what a complete website of a kind of business always has. For a shop, a clinic, a school, a booking
// business, a portfolio or a SaaS dashboard, every agent is told the standard data, API, pages, home-page sections and business rules
// of that industry, the integration blocks it needs are switched on, and code checks the contract (SRS sections 5, 6 and 7) for the
// required parts: the contract agent gets one more try with what is missing, and the page-completion pass writes missing pages.
//
// Shops and clinics build on the rules that already existed (COMMERCE_CONTRACT / SHOP_RULES in lib/quality.ts, lib/healthcare.ts):
// this adds what those do not cover (home sections, categories, reviews, the clinic's public pages ...). Pure module.
import { BLOCKS, type Block, type BlockId } from "@/lib/blocks/catalog";

export type IndustryId = "clinic" | "school" | "booking" | "shop" | "portfolio" | "saas";
export type IndustryAgent = "contract" | "frontend" | "backend" | "database";

export type Industry = {
  id: IndustryId;
  title: string;
  detect: RegExp;
  /** integration blocks every site of this kind gets (lib/blocks) */
  blocks: BlockId[];
  /** checked in the contract: each inner list is "one of these names" */
  required: { entities: string[][]; endpoints: string[][]; pages: string[][] };
  rules: Record<IndustryAgent, string>;
};

const list = (xs: string[][]) => xs.map((alts) => alts.join(" or ")).join(", ");

export const INDUSTRIES: readonly Industry[] = [
  {
    id: "clinic",
    title: "Clinic / doctors",
    detect: /\b(clinic|clinics|hospital|doctors?|dental|dentist|physician|physio\w*|diagnostic|pathology|lab tests?|opd|telemedicine|telehealth|patients?)\b/i,
    blocks: ["notifications", "maps"],
    required: {
      entities: [["DoctorProfile", "Doctor"], ["AvailabilitySlot", "Availability", "Schedule"], ["Appointment"]],
      endpoints: [["/api/doctors"], ["/api/appointments"]],
      pages: [["/doctors"], ["/doctors/[id]"], ["/appointments"], ["/admin/doctors"], ["/admin/appointments"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: CLINIC. Besides the healthcare rules, the site has: a public list of doctors with specialty filter (/doctors) and a doctor page with the next free slots and a "Book" button (/doctors/[id]); a Service or Specialty list on the home page; the clinic's timings (SiteSetting keys clinic.hours, clinic.emergencyPhone); /admin/doctors (add, edit, deactivate doctors and their weekly availability) and /admin/appointments (filter by date, doctor and status; confirm, cancel, mark completed).`,
      frontend: `
INDUSTRY TEMPLATE: CLINIC. Home page sections, in order: hero with the clinic name, a one-line promise and a "Book an appointment" button (to /doctors); specialties grid; featured doctors (photo, name, specialty, experience, fee, "Book"); how it works in 3 steps (choose a doctor, pick a time, visit); timings and the map (contact.address); an emergency notice ("In an emergency call 112 or go to the nearest hospital"). Booking: choose a date, see free slots as buttons (taken slots disabled), confirm in a Modal, then go to /appointments/[id].`,
      backend: `
INDUSTRY TEMPLATE: CLINIC. Free slots for a doctor and date are the doctor's AvailabilitySlot rows minus appointments that are not CANCELLED; booking re-checks the slot inside the transaction and returns 409 when it was just taken. A patient can cancel their own appointment until 2 hours before it starts. Confirming, cancelling and completing notify the patient (notify(), email: true).`,
      database: `
INDUSTRY TEMPLATE: CLINIC. Appointment has a unique constraint on [doctorId, scheduledAt] (no double booking), and indexes on [patientId, scheduledAt] and [doctorId, scheduledAt].`,
    },
  },
  {
    id: "school",
    title: "School / coaching / courses",
    detect: /\b(school|schools|college|university|academy|coaching|tuition|institute|courses?|students?|teachers?|e-?learning|lms|admissions?)\b/i,
    blocks: ["notifications", "uploads", "maps"],
    required: {
      entities: [["Course", "Class", "Program"], ["Enrollment", "Admission"], ["Notice", "Announcement"]],
      endpoints: [["/api/courses", "/api/classes", "/api/programs"], ["/api/enrollments", "/api/admissions"], ["/api/notices", "/api/announcements"]],
      pages: [["/courses", "/classes", "/programs"], ["/courses/[id]", "/classes/[id]", "/programs/[id]"], ["/notices", "/announcements"], ["/admissions", "/apply"], ["/admin/courses", "/admin/classes", "/admin/programs"], ["/admin/enrollments", "/admin/admissions"], ["/admin/notices", "/admin/announcements"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Entities (use these names unless the idea clearly needs others): Course (title, slug, description, durationWeeks, fee in paise, seats Int, startDate, active, imageUrl), Enrollment (userId, courseId, status PENDING|APPROVED|REJECTED|CANCELLED, createdAt; one per student per course), Notice (title, body, audience ALL|STUDENTS, publishedAt, pinned), Teacher (name, subject, bio, imageUrl) and Admission inquiries (name, phone, email, course, message, status NEW|CONTACTED|CLOSED). Pages: /courses, /courses/[id] (apply / enroll), /notices, /admissions (inquiry form), the student's /dashboard (my courses and notices), and admin pages for courses, enrollments, notices and admissions.`,
      frontend: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Home page sections, in order: hero with the institute name, results or a promise and two buttons ("Explore courses", "Admission inquiry"); highlights (years, students, results) from settings; featured courses (image, title, duration, fee, seats left); teachers; latest notices (pinned first); testimonials; the map. A course page shows seats left and an "Enroll" button that is disabled when full or already enrolled.`,
      backend: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Enrolling checks, inside a transaction, that the course is active, that seats are left (APPROVED + PENDING < seats) and that the student is not enrolled yet (409 otherwise). Admission inquiries are public (POST, rateLimit 5 per hour per ip, zod with phone and email validation) and notifyAdmins(). Approving or rejecting an enrollment notifies the student. Notices for STUDENTS are only returned to signed-in users.`,
      database: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Enrollment has @@unique([userId, courseId]) and indexes on [courseId, status]; Notice has an index on [pinned, publishedAt].`,
    },
  },
  {
    id: "booking",
    title: "Bookings (salon, spa, gym, consultants, rentals, tables)",
    detect: /\b(bookings?|book an? |appointments?|reservations?|reserve|slots?|salon|spa|barber|parlou?r|gym classes?|studio booking|consultation|tutor booking|car rental|turf|court booking|table booking|event booking|homestay)\b/i,
    blocks: ["notifications", "payments", "maps"],
    required: {
      entities: [["Service", "Package", "Resource"], ["Booking", "Appointment", "Reservation"]],
      endpoints: [["/api/services", "/api/packages", "/api/resources"], ["/api/bookings", "/api/appointments", "/api/reservations"], ["/api/availability", "/api/slots"]],
      pages: [["/services", "/packages"], ["/book", "/booking"], ["/bookings", "/my-bookings", "/appointments"], ["/admin/services", "/admin/packages"], ["/admin/bookings", "/admin/appointments", "/admin/reservations"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: BOOKINGS. Entities (use these names unless the idea clearly needs others): Service (name, description, durationMinutes, price in paise, active, imageUrl), StaffMember (name, role, imageUrl, active; optional when the business has no staff choice), BusinessHours (weekday 0-6, openMinute, closeMinute) and Booking (userId, serviceId, staffMemberId?, startAt, endAt, status PENDING|CONFIRMED|CANCELLED|COMPLETED, note). Endpoints: GET /api/availability?serviceId=&date=&staffMemberId= (free start times), the booking CRUD for the customer (own bookings only) and admin routes for services, staff, hours and bookings. Pages: /services, /book (service -> date -> time -> confirm), /bookings and /bookings/[id] (own bookings, cancel), /admin/services, /admin/bookings (calendar or list by day), /admin/schedule (business hours and days off).`,
      frontend: `
INDUSTRY TEMPLATE: BOOKINGS. Home page sections, in order: hero with a "Book now" button (to /book); services with duration and price; why choose us; staff (if any); opening hours and the map; reviews. /book is a clear step-by-step flow (service, staff if any, date picker for the next 30 days, free times as buttons, confirm in a Modal) that keeps the choice when the visitor must log in first. Show times in India time (Asia/Kolkata) with "today" and "tomorrow" labels.`,
      backend: `
INDUSTRY TEMPLATE: BOOKINGS. Free times = business hours of that weekday, in steps of the service's duration, minus overlapping bookings that are not CANCELLED (and minus the past). Creating a booking re-checks the overlap inside a db.$transaction and returns 409 "That time was just taken" when it overlaps; never trust endAt from the client (startAt + service duration). A customer can cancel their own booking until 2 hours before it starts. New bookings notifyAdmins(); confirmations and cancellations notify the customer. If the service has an advance fee, POST /api/bookings/[id]/pay uses startPayment (reference "booking:<id>") and lib/payment-hooks.ts confirms the booking when paid.`,
      database: `
INDUSTRY TEMPLATE: BOOKINGS. Booking has indexes on [startAt], [serviceId, startAt] and [userId, startAt]; BusinessHours has @@unique([weekday]) (or [staffMemberId, weekday]).`,
    },
  },
  {
    id: "shop",
    title: "Online shop",
    detect: /\b(shop|store|e-?commerce|cart|checkout|products?|catalog(?:ue)?|boutique|grocery|kirana|marketplace|sell|selling|order online|food delivery|restaurant menu)\b/i,
    blocks: ["payments", "notifications"],
    required: {
      entities: [["Product"], ["Category"], ["Order"], ["OrderItem"]],
      endpoints: [["/api/products"], ["/api/categories"], ["/api/orders"]],
      pages: [["/products"], ["/products/[id]", "/products/[slug]"], ["/cart"], ["/checkout"], ["/orders"], ["/orders/[id]"], ["/admin/products"], ["/admin/orders"], ["/admin/categories"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: SHOP. Besides the commerce rules: Category (name, slug, imageUrl, sortOrder) with GET /api/categories and /admin/categories; product list filters (category, price range, in stock) and sort (newest, price) with search; Review (productId, userId, rating 1-5, text; one per user per product, only for a product the user received in a DELIVERED order) shown on the product page with the average rating.`,
      frontend: `
INDUSTRY TEMPLATE: SHOP. Home page sections, in order: hero with an offer and a "Shop now" button; categories grid; featured / new products (with Add to cart); a trust strip (secure payments, delivery, easy returns, support); reviews; a footer with policies (shipping, returns, privacy, terms). Product pages show the images, price, stock, rating and reviews, and related products.`,
      backend: `
INDUSTRY TEMPLATE: SHOP. Product lists support ?category=&q=&min=&max=&sort= with take <= 50 and a cursor or page; only active products are public. A review is accepted only from a user with a DELIVERED order containing that product (403 otherwise) and once per product (409). Status changes of an order by the admin (SHIPPED, DELIVERED, CANCELLED) notify the customer with email: true.`,
      database: `
INDUSTRY TEMPLATE: SHOP. Category slug @unique; Product has indexes on [categoryId, active] and [active, createdAt]; Review has @@unique([productId, userId]).`,
    },
  },
  {
    id: "portfolio",
    title: "Portfolio / agency",
    detect: /\b(portfolio|my work|showcase|freelanc\w*|photographer|photography|designer|agency|architect\w*|artist|resume|cv|personal (?:site|website|brand))\b/i,
    blocks: ["notifications"],
    required: {
      entities: [["Project", "Work", "CaseStudy"], ["ContactMessage", "Inquiry", "Message"]],
      endpoints: [["/api/projects", "/api/work", "/api/case-studies"], ["/api/contact", "/api/inquiries", "/api/messages"]],
      pages: [["/work", "/projects", "/portfolio"], ["/work/[slug]", "/projects/[slug]", "/portfolio/[slug]", "/work/[id]", "/projects/[id]"], ["/admin/projects", "/admin/work"], ["/admin/messages", "/admin/inquiries"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: PORTFOLIO. Entities: Project (title, slug, summary, body, coverImageUrl, gallery image URLs, tags, client, year, featured, sortOrder, published), Testimonial (name, role, quote, imageUrl), Service (title, description, startingPrice?) and ContactMessage (name, email, phone?, message, status NEW|READ|ARCHIVED). Visitors do not need an account: the work, services, about and contact pages are public; the owner manages everything in the admin area (projects, testimonials, services, messages, site content).`,
      frontend: `
INDUSTRY TEMPLATE: PORTFOLIO. Home page sections, in order: hero with the person's or studio's name, one line about what they do and buttons "See my work" and "Contact"; featured projects as large image cards; services; testimonials; clients or numbers; a contact call to action. /work has tag filters and a grid; a project page tells the story (cover, summary, gallery opening in a Modal, results) with next/previous project links. Keep the design calm and image-first.`,
      backend: `
INDUSTRY TEMPLATE: PORTFOLIO. Only published projects are public (ordered by featured, sortOrder, year). The contact form is public: zod validation, rateLimit 5 per hour per ip, a hidden honeypot field that must stay empty, then notifyAdmins() and a reply-free confirmation for the visitor.`,
      database: `
INDUSTRY TEMPLATE: PORTFOLIO. Project slug @unique and an index on [published, featured, sortOrder].`,
    },
  },
  {
    id: "saas",
    title: "SaaS dashboard / team tool",
    detect: /\b(saas|crm|erp|team tool|project management|task manag\w*|workspaces?|multi-?tenant|b2b software|subscription software|analytics (?:tool|platform)|invoic\w* (?:app|software|tool)|inventory management|helpdesk|ticketing)\b/i,
    blocks: ["notifications"],
    required: {
      entities: [["Workspace", "Organization", "Team", "Company"], ["Membership", "Member", "TeamMember"], ["ActivityLog", "AuditLog", "Activity"]],
      endpoints: [["/api/workspaces", "/api/organizations", "/api/teams"], ["/api/members", "/api/memberships", "/api/team"], ["/api/invitations", "/api/invites"], ["/api/activity", "/api/activity-log", "/api/audit"]],
      pages: [["/dashboard"], ["/settings/team", "/team", "/settings/members"], ["/settings/workspace", "/settings/organization", "/settings"], ["/activity", "/settings/activity"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: SAAS DASHBOARD. Multi-user and team based: Workspace (name, slug, plan FREE|PRO, createdAt), Membership (userId, workspaceId, role OWNER|ADMIN|MEMBER), Invitation (workspaceId, email, role, tokenHash, expiresAt, acceptedAt) and ActivityLog (workspaceId, userId, action, entity, entityId, createdAt). Every resource of the idea belongs to a workspace (workspaceId). A new user gets their own workspace as OWNER. Pages: /dashboard (numbers and charts for the current workspace), the idea's resource pages, /settings/workspace, /settings/team (invite by email, change roles, remove), /activity, plus an accept-invitation page /invite/[token].`,
      frontend: `
INDUSTRY TEMPLATE: SAAS DASHBOARD. An app layout with a sidebar (resources, Team, Activity, Settings) and a workspace switcher; /dashboard shows 3 to 4 stat cards and simple charts drawn with plain SVG or CSS (no chart packages), recent activity and an empty-state onboarding checklist for new workspaces. Tables have search, filters, pagination and row actions with confirm Modals.`,
      backend: `
INDUSTRY TEMPLATE: SAAS DASHBOARD. EVERY query of a workspace resource checks membership first (db.membership.findFirst({ where: { userId: user.id, workspaceId } }), 404 when none) and filters by workspaceId, so one team can never see another team's data. Only OWNER/ADMIN may invite, change roles or delete; nobody can remove the last OWNER. Invitations: newToken(), store hashToken(token), expire in 7 days, single use, the link is emailed with sendTemplate("notification", ...). Changes write an ActivityLog row.`,
      database: `
INDUSTRY TEMPLATE: SAAS DASHBOARD. Membership @@unique([userId, workspaceId]); Workspace slug @unique; Invitation tokenHash @unique; every resource table has workspaceId with an index; ActivityLog has an index on [workspaceId, createdAt].`,
    },
  },
];

const byId = new Map(INDUSTRIES.map((i) => [i.id, i]));
export const industryById = (id: IndustryId): Industry => byId.get(id)!;

/** The industry of an idea: the first that matches, in the order above (a clinic that books appointments is a clinic). */
export function pickIndustry(idea: string): Industry | null {
  return INDUSTRIES.find((i) => i.detect.test(idea)) ?? null;
}

/** The blocks a build gets: those selected for it plus those its industry always needs (same order as BLOCKS). */
export function withIndustryBlocks(blocks: readonly Block[], industry: Industry | null): Block[] {
  return industry ? BLOCKS.filter((b) => blocks.includes(b) || industry.blocks.includes(b.id)) : [...blocks];
}

export function industryRules(agent: IndustryAgent, industry: Industry | null): string {
  if (!industry) return "";
  const r = industry.rules[agent];
  if (agent !== "contract") return r;
  return `${r}
The contract MUST contain (checked by code): entities ${list(industry.required.entities)}; endpoints ${list(industry.required.endpoints)}; pages ${list(industry.required.pages)}.`;
}

// ------------------------------------------------------------------------------------------------------------- the checks
const SECTION = (n: number) => new RegExp(`^#{1,3}\\s*${n}[.\\s]`, "m");
function section(contract: string, n: number): string {
  const m = SECTION(n).exec(contract);
  if (!m) return "";
  const rest = contract.slice(m.index);
  const next = rest.slice(4).search(/^#{1,3}\s*\d+[.\s]/m);
  return next >= 0 ? rest.slice(0, next + 4) : rest;
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "/doctors/[id]" also matches "/doctors/:id", "/doctors/{id}" and any other parameter name. */
/** An endpoint may continue ("/api/doctors/[id]" shows the resource exists); a page must be exactly that page. */
const routeRe = (r: string, exact = false) =>
  new RegExp("(^|[\\s|`(\"'])" + r.split(/\[[^\]]+\]/).map(esc).join("(?:\\[[^\\]]+\\]|:[A-Za-z_]+|\\{[^}]+\\})") + (exact ? "(?=$|[\\s|`)\"'?])" : "(?=$|[\\s|`)\"'?/])"), "m");

/** What the contract lacks for its industry, as instructions for the contract agent's second try (empty when complete). */
export function industryContractIssues(contract: string, industry: Industry | null): string[] {
  if (!industry) return [];
  const out: string[] = [];
  const data = section(contract, 5);
  const api = section(contract, 6);
  const pages = section(contract, 7);
  const missingEntities = industry.required.entities.filter((alts) => !alts.some((e) => new RegExp(`\\b${esc(e)}\\b`).test(data)));
  const missingEndpoints = industry.required.endpoints.filter((alts) => !alts.some((p) => routeRe(p).test(api)));
  const missingPages = industry.required.pages.filter((alts) => !alts.some((p) => routeRe(p, true).test(pages)));
  if (missingEntities.length) out.push(`Section 5 (${industry.title}) is missing the entities: ${list(missingEntities)}.`);
  if (missingEndpoints.length) out.push(`Section 6 (${industry.title}) is missing the endpoints: ${list(missingEndpoints)}.`);
  if (missingPages.length) out.push(`Section 7 (${industry.title}) is missing the pages: ${list(missingPages)}.`);
  return out;
}

/** The pages the industry needs (the first name of each), for the "every page must exist" completion pass. */
export function industryPages(industry: Industry | null, contract = ""): string[] {
  if (!industry) return [];
  const pages = section(contract, 7);
  // when the contract used another of the allowed names, that one is expected instead of the first
  return industry.required.pages.map((alts) => alts.find((p) => routeRe(p, true).test(pages)) ?? alts[0]);
}
