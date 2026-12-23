// Industry templates (Phase 3): what a complete website of a kind of business always has. For a shop, a clinic, a school, a booking
// business, a portfolio or a SaaS dashboard, every agent is told the standard data, API, pages, home-page sections and business rules
// of that industry, the integration blocks it needs are switched on, and code checks the contract (SRS sections 5, 6 and 7) for the
// required parts: the contract agent gets one more try with what is missing, and the page-completion pass writes missing pages.
//
// Phase 4c added the delivery / fleet tracking pack (on top of lib/tracking.ts), the local business pack (restaurants, bakeries,
// repair shops ...: WhatsApp, call, hours and Google business data from the business-info block), children's data rules for schools
// and the telemedicine rules for clinics. lib/docs/compliance.ts checks the generated code against each pack's checklist.
//
// Shops and clinics build on the rules that already existed (COMMERCE_CONTRACT / SHOP_RULES in lib/quality.ts, lib/healthcare.ts):
// this adds what those do not cover (home sections, categories, reviews, the clinic's public pages ...). Pure module.
import { BLOCKS, noOnlinePayment, type Block, type BlockId } from "@/lib/blocks/catalog";

export type IndustryId = "clinic" | "school" | "booking" | "shop" | "tracking" | "portfolio" | "saas" | "local";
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
    blocks: ["notifications", "maps", "business-info"],
    required: {
      entities: [["DoctorProfile", "Doctor"], ["AvailabilitySlot", "Availability", "Schedule"], ["Appointment"]],
      endpoints: [["/api/doctors"], ["/api/appointments"]],
      pages: [["/doctors"], ["/doctors/[id]"], ["/appointments"], ["/admin/doctors"], ["/admin/appointments"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: CLINIC. Besides the healthcare rules, the site has: a public list of doctors with specialty filter (/doctors) and a doctor page with the next free slots and a "Book" button (/doctors/[id]); a Service or Specialty list on the home page; the clinic's timings (SiteSetting keys clinic.hours, clinic.emergencyPhone); /admin/doctors (add, edit, deactivate doctors and their weekly availability) and /admin/appointments (filter by date, doctor and status; confirm, cancel, mark completed).
India's Telemedicine Practice Guidelines (2020): every doctor has a qualification and a registration number (State Medical Council / NMC) that the doctor page, every prescription and every consultation email show; a prescription has the doctor's name, qualification and registration number, the patient's name and age, the date, each medicine with strength, dose, frequency and duration, and the advice, and the patient can print it; a VIDEO appointment records the patient's consent to a teleconsultation (consentAt) when it is booked; a prescription goes to a pharmacy only after the patient explicitly agrees.`,
      frontend: `
INDUSTRY TEMPLATE: CLINIC. Home page sections, in order: hero with the clinic name, a one-line promise and a "Book an appointment" button (to /doctors); specialties grid; featured doctors (photo, name, specialty, experience, fee, "Book"); how it works in 3 steps (choose a doctor, pick a time, visit); timings and the map (contact.address); an emergency notice ("In an emergency call 112 or go to the nearest hospital"). Booking: choose a date, see free slots as buttons (taken slots disabled), confirm in a Modal, then go to /appointments/[id]. The doctor card and page show "Reg. No." with the registration number and the qualification; a prescription page is printable (a "Print / save as PDF" button calling window.print()).`,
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
INDUSTRY TEMPLATE: SCHOOL / COACHING. Entities (use these names unless the idea clearly needs others): Course (title, slug, description, durationWeeks, fee in paise, seats Int, startDate, active, imageUrl), Enrollment (userId, courseId, status PENDING|APPROVED|REJECTED|CANCELLED, createdAt; one per student per course), Notice (title, body, audience ALL|STUDENTS, publishedAt, pinned), Teacher (name, subject, bio, imageUrl) and Admission inquiries (name, phone, email, course, message, status NEW|CONTACTED|CLOSED). Pages: /courses, /courses/[id] (apply / enroll), /notices, /admissions (inquiry form), the student's /dashboard (my courses and notices), and admin pages for courses, enrollments, notices and admissions.
CHILDREN'S DATA (India DPDP Act 2023 section 9, DPDP Rules 2025 rule 10): students may be under 18. The student's record (profile, enrollment or admission) has dateOfBirth and, for anyone under 18, guardianName, guardianRelation, guardianPhone, guardianEmail and guardianConsentAt: the parent or guardian ticks "I am the parent or legal guardian of this student and I agree to this data being used for admission and teaching". Section 8 says: no advertising, no third-party analytics or tracking scripts and no profiling of students.`,
      frontend: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Home page sections, in order: hero with the institute name, results or a promise and two buttons ("Explore courses", "Admission inquiry"); highlights (years, students, results) from settings; featured courses (image, title, duration, fee, seats left); teachers; latest notices (pinned first); testimonials; the map. A course page shows seats left and an "Enroll" button that is disabled when full or already enrolled. Enrollment and admission forms ask for the date of birth first; for a student under 18 the guardian's name, relation, phone and email and the guardian's consent checkbox appear and are required. Never add analytics, advertising or tracking scripts.`,
      backend: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Enrolling checks, inside a transaction, that the course is active, that seats are left (APPROVED + PENDING < seats) and that the student is not enrolled yet (409 otherwise). Admission inquiries are public (POST, rateLimit 5 per hour per ip, zod with phone and email validation) and notifyAdmins(). Approving or rejecting an enrollment notifies the student. Notices for STUDENTS are only returned to signed-in users. The server works out the age from dateOfBirth itself (never trust a flag from the browser) and answers 400 to an under-18 enrollment or admission without the guardian's details and consent, storing guardianConsentAt = now(). A student's enrollments, results and fees are returned only to that student and to admins.`,
      database: `
INDUSTRY TEMPLATE: SCHOOL / COACHING. Enrollment has @@unique([userId, courseId]) and indexes on [courseId, status]; Notice has an index on [pinned, publishedAt]. The student's record has dateOfBirth DateTime? and the optional guardianName, guardianRelation, guardianPhone, guardianEmail (String?) and guardianConsentAt (DateTime?).`,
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
    detect: /\b(shop|store|e-?commerce|cart|checkout|products?|catalog(?:ue)?|boutique|grocery|kirana|marketplace|sell|selling|order online|food delivery)\b/i,
    blocks: ["payments", "notifications"],
    required: {
      entities: [["Product"], ["Category"], ["Order"], ["OrderItem"]],
      endpoints: [["/api/products"], ["/api/categories"], ["/api/orders"]],
      pages: [["/products"], ["/products/[id]", "/products/[slug]"], ["/cart"], ["/checkout"], ["/orders"], ["/orders/[id]"], ["/admin/products"], ["/admin/orders"], ["/admin/categories"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: SHOP. Besides the commerce rules: Category (name, slug, imageUrl, sortOrder) with GET /api/categories and /admin/categories; product list filters (category, price range, in stock) and sort (newest, price) with search; Review (productId, userId, rating 1-5, text; one per user per product, only for a product the user received in a DELIVERED order) shown on the product page with the average rating. India's Consumer Protection (E-Commerce) Rules 2020: section 7 also has /refund-policy (returns, refunds, exchanges, cancellations) and /shipping (areas, charges, delivery times), and the site settings include grievance.name, grievance.designation, grievance.phone and grievance.email.`,
      frontend: `
INDUSTRY TEMPLATE: SHOP. Home page sections, in order: hero with an offer and a "Shop now" button; categories grid; featured / new products (with Add to cart); a trust strip (secure payments, delivery, easy returns, support); reviews; a footer with policies (shipping, returns, privacy, terms). The footer also shows the business's name, address and customer-care phone and e-mail (contact.* settings) and a "Grievance officer" block (name, designation, phone, e-mail from the grievance.* settings, edited on /admin/content). /checkout shows the subtotal, the delivery charge and the taxes before the Pay button, and links /refund-policy. Product pages show the images, price, stock, rating and reviews, and related products.`,
      backend: `
INDUSTRY TEMPLATE: SHOP. Product lists support ?category=&q=&min=&max=&sort= with take <= 50 and a cursor or page; only active products are public. A review is accepted only from a user with a DELIVERED order containing that product (403 otherwise) and once per product (409). Status changes of an order by the admin (SHIPPED, DELIVERED, CANCELLED) notify the customer with email: true.`,
      database: `
INDUSTRY TEMPLATE: SHOP. Category slug @unique; Product has indexes on [categoryId, active] and [active, createdAt]; Review has @@unique([productId, userId]).`,
    },
  },
  {
    id: "tracking",
    title: "Delivery / fleet tracking",
    // narrower than lib/tracking.ts (whose rules any idea with "tracker" gets): a "fitness tracker" is not a fleet
    detect: /\b(fleet|vehicles?|trucks?|gps|geofenc\w*|live location|real[- ]time location|telematics|asset tracking|delivery (?:tracking|drivers?|boys?|partners?|executives?)|track (?:my |our |the )?(?:drivers?|vehicles?|trucks?|buses|deliveries|riders?|staff)|courier|dispatch\w*|ride[- ]?(?:hailing|sharing|share)|taxi|child tracker|pet tracker|live map)\b/i,
    blocks: ["notifications"],
    required: {
      entities: [["Device", "Vehicle", "Tracker"], ["LocationPoint", "Location", "Position"], ["Geofence", "Zone"], ["Alert"], ["ShareLink", "TrackingLink"]],
      endpoints: [["/api/ingest"], ["/api/live"], ["/api/devices", "/api/vehicles"], ["/api/geofences", "/api/zones"], ["/api/alerts"], ["/api/share", "/api/share-links"]],
      pages: [["/devices", "/vehicles"], ["/devices/[id]", "/vehicles/[id]"], ["/geofences", "/zones"], ["/alerts"], ["/track"], ["/share/[token]"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: DELIVERY / FLEET TRACKING. Besides the tracking rules: ShareLink (deviceId, tokenHash @unique, label, expiresAt, revokedAt, createdById, createdAt) lets the owner send a customer a link that shows ONE device live until it expires (at most 24 hours) or is revoked: POST /api/share (owner of the device; returns the plain link once), GET /api/share/[token] (public: only that device's name, last position, speed and lastSeenAt while the link is valid), DELETE /api/share/[id] (revoke), and the public page /share/[token]. Field staff have the role DRIVER and see only their own device and /track. Section 8 states the location retention (points older than 90 days are deleted) and that location is collected only while sharing is switched on.`,
      frontend: `
INDUSTRY TEMPLATE: DELIVERY / FLEET TRACKING. "/" is a full-height LiveMap with a side list of devices (status chip MOVING / IDLE / OFFLINE, speed, battery, "last seen 3 min ago") and the number of open alerts; choosing a device centres the map on it. /devices/[id] has "Share live location" (1, 4 or 24 hours; copy the link or send it on WhatsApp with https://wa.me/?text=<encoded link>) and the list of active links with Revoke. /share/[token] is public and minimal: the map of that one device, its name, "Updated 12 s ago", polling every 5 seconds, and a clear "This link has expired" page. /track (the phone as the tracker) has one big Start / Stop sharing button, says that the location is sent only while sharing is on, and shows a visible "Sharing your location" bar while it is.`,
      backend: `
INDUSTRY TEMPLATE: DELIVERY / FLEET TRACKING. Share links: newToken(), store only hashToken(token), look links up by the hash, expiresAt at most 24 hours ahead, never show a token again after it was created. GET /api/share/[token] has rateLimit 60 per minute per ip, answers 404 for unknown, expired or revoked links, and returns no owner data and no history. Every device, history, geofence and alert route checks that the device belongs to the signed-in user (404 otherwise); a DRIVER sees only the device assigned to them. POST /api/admin/cleanup (ADMIN) deletes LocationPoint rows older than 90 days and returns how many.`,
      database: `
INDUSTRY TEMPLATE: DELIVERY / FLEET TRACKING. ShareLink has tokenHash @unique and an index on [deviceId, expiresAt]; LocationPoint keeps its index on [deviceId, recordedAt] and gets one on [recordedAt] for the cleanup.`,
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
  {
    id: "local",
    title: "Local business (restaurant, café, bakery, repair, tailor, home services)",
    detect: /\b(local business|small business|restaurants?|caf[eé]s?|coffee shop|bakery|bakeries|cake shop|sweet shop|mithai|dhaba|tiffin|caterers?|catering|cloud kitchen|food stall|tea stall|juice (?:bar|shop|centre|center)|tailor\w*|laundry|dry clean\w*|plumb(?:er|ers|ing)|electricians?|carpenters?|repair\w*|mechanic|garage|car wash|pest control|florist|optician|printing shop|xerox|travel agency|tour operator|packers and movers|ac service)\b/i,
    blocks: ["notifications", "maps", "business-info"],
    required: {
      entities: [["MenuItem", "Service", "Item", "PriceItem"], ["Enquiry", "Inquiry", "ContactMessage", "Lead"]],
      endpoints: [["/api/menu", "/api/services", "/api/items"], ["/api/enquiries", "/api/inquiries", "/api/contact"]],
      pages: [["/menu", "/services", "/price-list"], ["/gallery", "/photos"], ["/contact"], ["/admin/menu", "/admin/services", "/admin/items"], ["/admin/enquiries", "/admin/inquiries", "/admin/messages"], ["/admin/content"]],
    },
    rules: {
      contract: `
INDUSTRY TEMPLATE: LOCAL BUSINESS. Visitors come to call, message on WhatsApp, visit or send an enquiry, so visitors need no account and there is no cart unless the idea asks for online orders. Entities (use these names unless the idea clearly needs others): MenuItem for food businesses or Service for the others (name, description, price in paise Int? where null means "price on request", categoryId, isVeg Boolean? and allergens String? for food, imageUrl, available, sortOrder), Category (name, sortOrder), Enquiry (name, phone, message, preferredContact WHATSAPP|CALL|EMAIL, status NEW|CONTACTED|CLOSED, createdAt), GalleryImage (imageUrl, caption, sortOrder) and Testimonial (name, quote, rating 1-5, published). Pages: "/", /menu (or /services), /gallery, /contact (hours, map, enquiry form), /privacy, /admin/menu (or /admin/services), /admin/enquiries, /admin/content (business details and weekly hours), /admin/gallery.`,
      frontend: `
INDUSTRY TEMPLATE: LOCAL BUSINESS. Home page sections, in order: hero with the business name, "Open now", a one-line promise and the WhatsApp and Call buttons; three short reasons to choose them; the menu or services by category with prices (food: a green veg or red non-veg mark on each item); the gallery; testimonials with a "Review us on Google" link; the opening hours next to the map and "Get directions"; the enquiry form. /menu (or /services) groups items by category with a jump bar of categories, shows "Price on request" when there is no price and marks unavailable items; food menus say "Ask us about allergens" and show an item's allergens when set. Prices use Intl.NumberFormat with the site's currency (₹ by default, no decimals). The enquiry form links to /privacy and says the business will reply by WhatsApp, call or email.`,
      backend: `
INDUSTRY TEMPLATE: LOCAL BUSINESS. GET /api/menu (or /api/services) is public and returns only available items grouped by category, in sortOrder. POST /api/enquiries is public: zod (name 2 to 80 characters, phone 10 to 15 digits, message up to 1000, preferredContact), rateLimit 5 per hour per ip, a hidden honeypot field that must stay empty, store it as NEW, then notifyAdmins(). Admin routes manage categories, items, gallery images, testimonials and enquiries (status changes); only published testimonials are public.`,
      database: `
INDUSTRY TEMPLATE: LOCAL BUSINESS. MenuItem / Service has an index on [categoryId, available, sortOrder]; Enquiry has an index on [status, createdAt].`,
    },
  },
];

const byId = new Map(INDUSTRIES.map((i) => [i.id, i]));
export const industryById = (id: IndustryId): Industry => byId.get(id)!;

/** The industry of an idea: the first that matches, in the order above (a clinic that books appointments is a clinic). */
export function pickIndustry(idea: string): Industry | null {
  let first = INDUSTRIES.find((i) => i.detect.test(idea)) ?? null;
  // "a tailoring shop", "a sweet shop": the word shop alone is a local business; selling online is a shop
  if (first?.id === "shop" && byId.get("local")!.detect.test(idea) && !SELLS_ONLINE.test(idea)) first = byId.get("local")!;
  // "only these pages": the template still knows the kind of site (its legal rules stay) but adds nothing of its own
  return first && exactScope(idea) ? exactScoped(first) : first;
}

// ------------------------------------------------------------------------------------------------------------- exact scope
// A template adds what a site of its kind USUALLY has (a shop: categories admin, reviews ...; a school: courses, admissions,
// notices ...). When the person says "only these pages" / "exactly these" / "nothing else", or answers Agent 1's scope question with
// "Only what I listed" (lib/planning.ts), those extras are not wanted: more code nobody asked for is more that can fail. The
// template's LEGAL rules stay (children's data for schools, the telemedicine rules for clinics): they apply to what is built.
export const EXACT_SCOPE =
  /\b(exactly (?:these|the following|what i (?:listed|asked(?: for)?))|only (?:these|the following) (?:pages?|features?|screens?)|only what i (?:listed|asked(?: for)?)|keep it to (?:exactly )?(?:these|what i (?:listed|asked(?: for)?))|no (?:other|extra|additional) (?:pages?|features?|screens?)|just these (?:pages?|features?|screens?))\b/i;
export const exactScope = (idea: string): boolean => EXACT_SCOPE.test(idea);
/** For Agent 1 when the person asked for exactly what they listed. */
export const EXACT_SCOPE_RULE = `

EXACT SCOPE: the person said they want exactly what they listed (for example "only these pages" or "Only what I listed"). Build those pages, roles and features, plus only what every site needs to work (sign-in, the user's own area, the admin pages for what they listed, privacy and terms), and nothing else: no extra pages, sections, entities or features that this kind of site usually has.`;
const LEGAL_RULE = /^(CHILDREN'S DATA|India's Telemedicine)/;
/** The template without its extras: no required parts, no blocks of its own, only its legal rules. */
export function exactScoped(industry: Industry): Industry {
  const legal = industry.rules.contract
    .split("\n")
    .filter((l) => LEGAL_RULE.test(l.trim()))
    .join("\n");
  return {
    ...industry,
    blocks: [],
    required: { entities: [], endpoints: [], pages: [] },
    rules: { contract: legal ? `\n${legal}` : "", frontend: "", backend: "", database: "" },
  };
}
/** The pages a template would add (for Agent 1's scope question), e.g. "/courses, /admissions, /notices". */
export const usualPages = (industry: Industry): string => industry.required.pages.map((alts) => alts[0]).filter((p) => !p.includes("[")).join(", ");
const SELLS_ONLINE = /\b(cart|checkout|e-?commerce|order(?:s|ing)? online|online (?:store|shop|orders?)|sell\w*|products?|catalog(?:ue)?|delivery|marketplace|buy)\b/i;

/** The blocks a build gets: those selected for it plus those its industry always needs (same order as BLOCKS). */
/** The blocks plus the template's own. `idea`: "no online payment" there keeps the shop template's payments block out. */
export function withIndustryBlocks(blocks: readonly Block[], industry: Industry | null, idea = ""): Block[] {
  const unwanted = (b: Block) => b.id === "payments" && noOnlinePayment(idea);
  return industry ? BLOCKS.filter((b) => blocks.includes(b) || (industry.blocks.includes(b.id) && !unwanted(b))) : [...blocks];
}

export function industryRules(agent: IndustryAgent, industry: Industry | null): string {
  if (!industry) return "";
  const r = industry.rules[agent];
  if (agent !== "contract" || !industry.required.pages.length) return r;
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
