// The public benchmark: a FIXED suite of realistic website requests (never edit one in place: a changed prompt breaks the
// trend; retire it and add a new id instead). Each is built the way a paying customer's build is (PRO tier: compiled, run,
// tested, repaired). Suites: "pilot" = 5 prompts to measure real costs, "gate" = 10 prompts before a release, "full" = the original 50
// (the published trend), "standard" = 8 everyday ideas (bakery orders, to-do, clinic, school, portfolio, store, events, habit
// tracker app) that show whether builds pass the first time; `npm run benchmark:local` runs it on your own machine. Every suite is
// started BY HAND (.github/workflows/benchmark.yml or the npm script): each build costs real AI money. Run by scripts/benchmark.ts.

export type BenchCategory =
  | "shop" | "clinic" | "school" | "booking" | "saas" | "restaurant" | "tracking" | "local-services"
  | "events" | "real-estate" | "nonprofit" | "jobs" | "fitness" | "portfolio" | "productivity";

/** `kind: "app"` builds it as an installable app (lib/app-mode.ts), like a customer who chose App. */
/** `inFull: false` keeps a prompt out of the full suite, so the published monthly trend stays the same 50 prompts. */
export type BenchPrompt = { id: string; category: BenchCategory; prompt: string; pilot?: boolean; gate?: boolean; standard?: boolean; kind?: "app"; inFull?: boolean };

export const BENCH_PROMPTS: BenchPrompt[] = [
  // ---- shop (6)
  { id: "shop-saree", category: "shop", gate: true, pilot: true, standard: true, prompt: "An online store for handloom sarees from Varanasi. Customers browse by fabric and colour, add to cart and pay with UPI or card in rupees. The owner adds products with photos, manages stock and sees orders with shipping status." },
  { id: "shop-bakery", category: "shop", standard: true, prompt: "A home bakery website where people order custom cakes for a date, choose size and flavour, add a message on the cake and pay online. The baker sees orders for each day and marks them ready." },
  { id: "shop-electronics", category: "shop", prompt: "A small electronics shop selling phone accessories. Product search and filters by brand and price, cart, coupon codes, checkout, order history for customers, and an admin page for products, coupons and refunds." },
  { id: "shop-organic", category: "shop", prompt: "A weekly organic vegetable box subscription. Customers pick a box size, skip weeks, and change their delivery address. Admin manages boxes, delivery areas by pincode, and sees this week's packing list." },
  { id: "shop-books", category: "shop", prompt: "A second-hand bookshop where people can sell their used books to the shop and buy others. Sellers submit a book with condition and price; the admin approves listings. Buyers search by title or author and check out." },
  { id: "shop-handmade", category: "shop", prompt: "A marketplace page for one craftswoman selling handmade jewellery: product gallery, product details with sizes, wishlist, cart and checkout, reviews from buyers who ordered, and a dashboard for her sales." },

  // ---- clinic / healthcare (5)
  { id: "clinic-dental", category: "clinic", gate: true, pilot: true, standard: true, prompt: "A dental clinic website. Patients see the dentists and services, book an appointment slot, get a confirmation, and can cancel or reschedule. Reception sees the day's appointments and marks patients as arrived." },
  { id: "clinic-physio", category: "clinic", prompt: "A physiotherapy centre where patients book sessions with a therapist, see their exercise plan written by the therapist, and track their progress. Therapists manage their weekly availability." },
  { id: "clinic-pet", category: "clinic", prompt: "A veterinary clinic: pet owners register their pets, book check-ups and vaccinations, and see each pet's vaccination history. Staff add visit notes and the next due vaccination." },
  { id: "clinic-lab", category: "clinic", prompt: "A diagnostic lab website where patients book a blood test at home, choose a time slot and address, pay online, and later download their report. Lab staff upload reports and assign collectors." },
  { id: "clinic-therapy", category: "clinic", prompt: "An online counselling practice: clients fill a private intake form, book video sessions with a counsellor, and pay per session. Counsellors keep private session notes that only they can read." },

  // ---- school / education (5)
  { id: "school-coaching", category: "school", gate: true, pilot: true, standard: true, prompt: "A coaching institute for class 10 and 12 students. Students enrol in batches, see the timetable, download study material and see their test marks. Teachers upload material and enter marks; the admin manages batches and fees." },
  { id: "school-music", category: "school", prompt: "A music school where students book trial lessons for guitar, piano or vocals, then buy lesson packs. Teachers set their availability and mark attendance; students see remaining lessons." },
  { id: "school-courses", category: "school", prompt: "An online course site with video lessons grouped into modules, quizzes after each module, progress tracking and a certificate when the course is finished. Instructors create courses and see student progress." },
  { id: "school-preschool", category: "school", prompt: "A preschool website for parents: admission enquiry form, daily activity updates and photos per class visible only to that class's parents, fee payment and a notice board managed by teachers." },
  { id: "school-library", category: "school", prompt: "A school library system: students search books, reserve them and see due dates; the librarian issues and returns books, sees overdue books and sends reminders." },

  // ---- booking (5)
  { id: "booking-salon", category: "booking", gate: true, pilot: true, prompt: "A beauty salon booking site. Customers choose services, a stylist and a time, pay a deposit online, and get reminders. Stylists see their schedule; the owner manages services, prices and staff hours." },
  { id: "booking-homestay", category: "booking", prompt: "A homestay in the hills with four rooms. Guests check availability for dates, book a room, pay in advance and leave a review after their stay. The owner blocks dates and sees upcoming check-ins." },
  { id: "booking-turf", category: "booking", prompt: "A sports turf booking website: football and cricket slots by the hour, online payment, a calendar showing free slots, and a manager page to block slots for maintenance and see daily revenue." },
  { id: "booking-coworking", category: "booking", prompt: "A coworking space where members book desks and meeting rooms by the hour, buy monthly plans and see invoices. Admin sees occupancy and manages rooms." },
  { id: "booking-tutor", category: "booking", prompt: "A platform for booking one-to-one tutors: students search tutors by subject and price, book a session, pay, and rate the tutor afterwards. Tutors set their subjects, rates and availability." },

  // ---- SaaS (5)
  { id: "saas-invoice", category: "saas", gate: true, pilot: true, prompt: "An invoicing app for freelancers: manage clients, create invoices with line items and GST, mark them paid, and see a dashboard of unpaid and overdue invoices. Each user only sees their own data." },
  { id: "saas-crm", category: "saas", prompt: "A simple CRM for a small sales team: contacts, companies, deals in pipeline stages, tasks with due dates, and a dashboard per salesperson. Managers see the whole team's pipeline." },
  { id: "saas-helpdesk", category: "saas", prompt: "A customer support helpdesk: customers raise tickets, agents reply and change status, tickets are assigned to agents, and there is a knowledge base of articles. Admin sees response times." },
  { id: "saas-hr", category: "saas", prompt: "A leave management app for a company: employees apply for leave, managers approve or reject, everyone sees their leave balance, and HR sets leave types and holidays." },
  { id: "saas-feedback", category: "saas", prompt: "A product feedback board: users post feature requests, vote and comment; the team changes request status (planned, in progress, done) and publishes a changelog." },

  // ---- restaurant / food (4)
  { id: "food-cloud-kitchen", category: "restaurant", gate: true, prompt: "A cloud kitchen website with a menu by category, food customisation, cart, delivery or pickup, online payment, and live order status. The kitchen sees incoming orders and updates their status." },
  { id: "food-tiffin", category: "restaurant", prompt: "A tiffin service with monthly meal plans: customers choose veg or non-veg plans, pause days, and pay monthly. The admin sees tomorrow's meal count by area." },
  { id: "food-cafe", category: "restaurant", prompt: "A café website with the menu, table reservations, an events page for live music nights, and a loyalty program where customers collect points per visit." },
  { id: "food-catering", category: "restaurant", prompt: "A catering business: customers request a quote for an event with guest count and menu choices, the owner sends a quote, the customer accepts and pays an advance." },

  // ---- tracking / logistics (4)
  { id: "track-courier", category: "tracking", gate: true, prompt: "A local courier service: customers book a pickup, get a tracking number and follow the parcel's status; delivery staff update status and upload proof of delivery; admin assigns parcels to staff." },
  { id: "track-fleet", category: "tracking", prompt: "A fleet management app for a small transport company: vehicles, drivers, trips with start and end, fuel entries, and service reminders. Managers see costs per vehicle." },
  { id: "track-inventory", category: "tracking", prompt: "Warehouse inventory tracking: products with SKUs, stock in and out entries, low stock alerts, suppliers and purchase orders. Staff can only record movements; managers approve purchase orders." },
  { id: "track-assets", category: "tracking", prompt: "An office asset tracker: laptops and equipment assigned to employees, return dates, repair history and an audit report of who has what." },

  // ---- local services (4)
  { id: "local-plumber", category: "local-services", gate: true, prompt: "A home repair service (plumbing, electrical, carpentry): customers book a visit, describe the problem with photos, get a price estimate, and rate the technician. Admin assigns technicians to jobs." },
  { id: "local-laundry", category: "local-services", prompt: "A laundry pickup service: book a pickup, choose wash or dry-clean per item, pay online, and track the order. Staff update order status." },
  { id: "local-cleaning", category: "local-services", prompt: "A house cleaning company: customers choose a cleaning package and date, add extras, and pay. Cleaners see their jobs for the day; admin manages packages and cleaner schedules." },
  { id: "local-tailor", category: "local-services", prompt: "A tailoring shop: customers save their measurements, place stitching orders with fabric photos and a delivery date, and track progress. The tailor manages orders by due date." },

  // ---- events / community (4)
  { id: "events-tickets", category: "events", gate: true, standard: true, prompt: "An event ticketing site for a city's comedy shows: event listings, seat categories with prices, ticket purchase with a QR code, and a check-in page for staff that scans and marks tickets used." },
  { id: "events-wedding", category: "events", prompt: "A wedding website for a couple: event schedule, RSVP for each function with guest count and meal choice, a photo gallery, and an admin view of RSVPs." },
  { id: "events-society", category: "events", prompt: "A housing society portal: residents pay maintenance, raise complaints, book the clubhouse, and read notices. The committee manages complaints and sees dues." },
  { id: "events-club", category: "events", prompt: "A running club website: members sign up for weekly runs, log their distances, see a monthly leaderboard, and pay the annual membership fee." },

  // ---- real estate (2)
  { id: "realestate-listings", category: "real-estate", gate: true, prompt: "A real estate listings site: agents post properties for rent or sale with photos and price, buyers search by city, budget and bedrooms, save favourites and send enquiries to the agent." },
  { id: "realestate-rent", category: "real-estate", prompt: "A rent collection app for landlords with several flats: tenants, rent due dates, online rent payment, receipts, and maintenance requests from tenants." },

  // ---- nonprofit (2)
  { id: "ngo-donations", category: "nonprofit", prompt: "An NGO website for animal rescue: campaigns with goals, online donations with receipts, a volunteer sign-up form, and an admin page for campaigns and donor list." },
  { id: "ngo-foodbank", category: "nonprofit", prompt: "A food bank coordination site: restaurants post surplus food pickups, volunteers claim pickups, and the coordinator sees what was collected each week." },

  // ---- jobs / marketplace (2)
  { id: "jobs-board", category: "jobs", prompt: "A job board for startups: companies post jobs, candidates create profiles and apply with a resume, and companies move applicants through stages. Admin approves new companies." },
  { id: "jobs-freelance", category: "jobs", prompt: "A freelance marketplace for designers: clients post projects with a budget, designers send proposals, the client hires one and both can message about the project." },

  // ---- fitness (2)
  { id: "fitness-gym", category: "fitness", prompt: "A gym website: membership plans with online payment, class schedule with booking and a waitlist, and trainers who mark attendance. Members see their membership expiry." },
  { id: "fitness-yoga", category: "fitness", prompt: "An online yoga studio with live class schedule, class packs, recordings available only to members, and an instructor page to add classes." },

  // ---- everyday ideas added for the "standard" suite (2026-12-23)
  { id: "todo-app", inFull: false, category: "productivity", standard: true, prompt: "A to-do list website. Users sign up with email, add tasks with a title and a due date, mark them done, edit or delete them, and filter by All, Active and Done. Each user only sees their own tasks." },
  { id: "portfolio-designer", inFull: false, category: "portfolio", standard: true, prompt: "A portfolio website for a freelance graphic designer: a home page with her best work, a projects page with case studies, an about page, and a contact form that sends her the message. She adds and edits projects from an admin page." },
  { id: "app-habits", inFull: false, category: "productivity", standard: true, kind: "app", prompt: "A habit tracker app called Streaks. Users sign up with email. Tabs: Today (my habits with a tick button and the current streak), Add habit (name, icon, days per week), Stats (last 30 days as a calendar grid and the best streak) and Profile (name, reminder time, log out). Habits can be edited or deleted and are saved per user." },
];

export type BenchSuite = "pilot" | "gate" | "full" | "standard";

/** The 8 everyday ideas, in a fixed order. */
export const STANDARD_ORDER = ["shop-bakery", "todo-app", "clinic-dental", "school-coaching", "portfolio-designer", "shop-saree", "events-tickets", "app-habits"] as const;

export function suitePrompts(suite: BenchSuite): BenchPrompt[] {
  if (suite === "pilot") return BENCH_PROMPTS.filter((p) => p.pilot);
  if (suite === "gate") return BENCH_PROMPTS.filter((p) => p.gate);
  if (suite === "standard") return STANDARD_ORDER.map((id) => BENCH_PROMPTS.find((p) => p.id === id)!);
  return BENCH_PROMPTS.filter((p) => p.inFull !== false);
}
