// Phase 4c: industry packs. Which pack an idea gets (local business and delivery / fleet tracking are new), the rules each pack adds
// (children's data for schools, the telemedicine rules for clinics, share links for tracking), and the business-info block that
// local businesses get: WhatsApp, call, "Open now", the weekly hours and the Google business data, run as real code.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { INDUSTRIES, industryById, industryContractIssues, industryPages, industryRules, pickIndustry, withIndustryBlocks } from "@/lib/industries";
import { blockById, blockIds, blocksFor, blockRules } from "@/lib/blocks";
import { isHealthcareIdea, SRS_HEALTH_ADDENDUM } from "@/lib/healthcare";
import { createHarness, type Harness } from "./blocks-harness";

const id = (idea: string) => pickIndustry(idea)?.id ?? null;

describe("which pack an idea gets", () => {
  it("local businesses and fleets get their own packs; shops, bookings and clinics keep theirs", () => {
    const cases: [string, string | null][] = [
      ["A website for my South Indian restaurant in Chennai", "local"],
      ["Bakery in Indore that takes cake enquiries on WhatsApp", "local"],
      ["AC repair and service business in Pune", "local"],
      ["Tailoring shop website with our price list", "local"],
      ["Sweet shop in Jaipur with our timings and WhatsApp", "local"],
      ["Bakery online store with cart and checkout", "shop"], // selling online is a shop
      ["Fleet tracking for our 40 trucks with geofence alerts", "tracking"],
      ["Delivery tracking for my courier business", "tracking"],
      ["An online store for handloom sarees with order tracking", "shop"], // a store first, tracking rules on top
      ["Food delivery app for our cloud kitchen", "shop"], // ordering online needs a cart
      ["A restaurant with table booking", "booking"],
      ["Salon booking with stylists and appointments", "booking"],
      ["A dental clinic where patients book appointments online", "clinic"],
      ["A fitness tracker with a nice dashboard", null], // "tracker" alone is no fleet
      ["A personal travel blog", null],
    ];
    for (const [idea, want] of cases) expect(id(idea), idea).toBe(want);
  });
  it("'appointment' alone no longer makes an app medical: a salon does not get the doctor / patient rules", () => {
    expect(isHealthcareIdea("Salon booking with stylists and appointments")).toBe(false);
    expect(isHealthcareIdea("Consultant appointment booking")).toBe(false);
    expect(isHealthcareIdea("Book an appointment with a dentist")).toBe(true);
    expect(isHealthcareIdea("Telemedicine for rural patients")).toBe(true);
  });
  it("the new packs switch on their blocks and the contract check names their missing parts", () => {
    expect(blockIds(withIndustryBlocks([], industryById("local")))).toEqual(["notifications", "maps", "business-info"]);
    expect(blockIds(withIndustryBlocks([], industryById("tracking")))).toEqual(["notifications"]);
    const contract = ["# C", "## 5. Data Model", "### MenuItem", "## 6. API Contract", "| GET | /api/menu | public |", "## 7. Pages & UI Flows", "| /menu | menu |", "| /contact | contact |"].join("\n");
    expect(industryContractIssues(contract, industryById("local"))).toEqual([
      "Section 5 (Local business (restaurant, café, bakery, repair, tailor, home services)) is missing the entities: Enquiry or Inquiry or ContactMessage or Lead.",
      "Section 6 (Local business (restaurant, café, bakery, repair, tailor, home services)) is missing the endpoints: /api/enquiries or /api/inquiries or /api/contact.",
      "Section 7 (Local business (restaurant, café, bakery, repair, tailor, home services)) is missing the pages: /gallery or /photos, /admin/menu or /admin/services or /admin/items, /admin/enquiries or /admin/inquiries or /admin/messages, /admin/content.",
    ]);
    expect(industryPages(industryById("tracking"), "## 7. Pages\n| /vehicles | v |\n| /vehicles/[id] | v |")).toEqual(["/vehicles", "/vehicles/[id]", "/geofences", "/alerts", "/track", "/share/[token]"]);
    expect(INDUSTRIES.map((i) => i.id)).toEqual(["clinic", "school", "booking", "shop", "tracking", "portfolio", "saas", "local"]);
  });
});

describe("the rules each pack adds", () => {
  it("schools: guardian consent for students under 18, checked by the server, and no trackers (DPDP Act section 9)", () => {
    const school = industryById("school");
    expect(industryRules("contract", school)).toMatch(/under 18[\s\S]*guardianConsentAt[\s\S]*no third-party analytics/);
    expect(industryRules("frontend", school)).toMatch(/date of birth first[\s\S]*guardian's consent checkbox/);
    expect(industryRules("backend", school)).toMatch(/works out the age from dateOfBirth itself[\s\S]*400/);
    expect(industryRules("database", school)).toContain("guardianConsentAt (DateTime?)");
  });
  it("clinics: the doctor's registration number on the page and every prescription, consent for video visits", () => {
    const clinic = industryById("clinic");
    expect(industryRules("contract", clinic)).toMatch(/Telemedicine Practice Guidelines[\s\S]*registration number[\s\S]*consentAt[\s\S]*pharmacy only after the patient explicitly agrees/);
    expect(industryRules("frontend", clinic)).toContain('"Reg. No."');
    expect(SRS_HEALTH_ADDENDUM(false)).toMatch(/licenseNumber = the State Medical Council \/ NMC registration number/);
    expect(blockIds(withIndustryBlocks([], clinic))).toContain("business-info"); // call, WhatsApp and timings for the clinic
  });
  it("tracking: share links are hashed, expire within 24 hours and show one device only", () => {
    const t = industryById("tracking");
    expect(industryRules("contract", t)).toMatch(/ShareLink[\s\S]*at most 24 hours[\s\S]*\/share\/\[token\]/);
    expect(industryRules("backend", t)).toMatch(/store only hashToken\(token\)[\s\S]*404 for unknown, expired or revoked links[\s\S]*older than 90 days/);
  });
  it("local businesses: the agents are told to use the provided components and never to write them", () => {
    const rules = blockRules("frontend", [blockById("business-info")]);
    for (const c of ["ContactBar", "OpenNow", "HoursTable", "BusinessJsonLd", "HoursEditor"]) expect(rules).toContain(`import ${c} from "@/components/${c === "HoursEditor" ? "admin/" : ""}${c}"`);
    expect(rules).toContain("do NOT write lib/local-business.ts");
    expect(blockIds(blocksFor({ idea: "A website for my plumbing business" }))).toEqual(["business-info"]);
    expect(blockIds(blocksFor({ idea: "A personal travel blog" }))).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------- the block's code, for real
let h: Harness;
let lb: typeof import("../blocks/business-info/lib/local-business");
beforeAll(async () => {
  h = createHarness();
  lb = await h.import("lib/local-business.ts");
});
afterAll(() => h?.cleanup());

const WEEK = JSON.stringify([
  { closed: true }, // Sunday
  { open: "09:00", close: "21:00" },
  { open: "09:00", close: "21:00" },
  { open: "09:00", close: "21:00" },
  { open: "09:00", close: "21:00" },
  { open: "18:00", close: "02:00" }, // Friday: late night, closes after midnight
  { open: "09:00", close: "21:00" },
]);
const at = (iso: string) => lb.openStatus(lb.parseHours(WEEK), new Date(iso)).label;

describe("business-info: phone links", () => {
  it("Indian numbers in every usual spelling become one international number; anything else gives no link", () => {
    for (const p of ["98765 43210", "+91 98765-43210", "09876543210", "0091 9876543210", "919876543210"]) expect(lb.phoneDigits(p), p).toBe("919876543210");
    for (const p of ["", null, "12345", "call me", "1".repeat(16)]) expect(lb.phoneDigits(p), String(p)).toBe("");
    expect(lb.telUrl("98765 43210")).toBe("tel:+919876543210");
    expect(lb.telUrl("abc")).toBe("");
  });
  it("WhatsApp links carry an encoded first message, cut to 500 characters", () => {
    expect(lb.whatsappUrl("9876543210", "Hi, is the cake ready? & thanks")).toBe("https://wa.me/919876543210?text=" + encodeURIComponent("Hi, is the cake ready? & thanks"));
    expect(lb.whatsappUrl("9876543210")).toBe("https://wa.me/919876543210");
    expect(decodeURIComponent(lb.whatsappUrl("9876543210", "x".repeat(900)).split("text=")[1])).toHaveLength(500);
    expect(lb.whatsappUrl("not a number", "hi")).toBe("");
  });
  it("directions use valid coordinates, else the address, else nothing", () => {
    expect(lb.directionsLink({ lat: "12.9716", lng: "77.5946", address: "MG Road" })).toBe("https://www.google.com/maps/dir/?api=1&destination=12.971600%2C77.594600");
    expect(lb.directionsLink({ lat: "0", lng: "0", address: "MG Road, Bengaluru" })).toBe("https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent("MG Road, Bengaluru"));
    expect(lb.directionsLink({ lat: "200", lng: "1" })).toBe("");
  });
});

describe("business-info: opening hours (India time)", () => {
  it("reads the setting; broken text means 'not set' and a broken day counts as closed", () => {
    expect(lb.parseHours("")).toEqual([]);
    expect(lb.parseHours("{oops")).toEqual([]);
    expect(lb.parseHours("[1,2]")).toEqual([]);
    const week = lb.parseHours(JSON.stringify([{ open: "9:00", close: "21:00" }, { open: "10:00", close: "10:00" }, null, {}, { closed: true, open: "09:00", close: "18:00" }, { open: "24:00", close: "02:00" }, { open: "08:30", close: "13:00" }]));
    expect(week).toEqual([{ closed: true }, { closed: true }, { closed: true }, { closed: true }, { closed: true }, { closed: true }, { open: "08:30", close: "13:00" }]);
    expect(lb.formatTime("00:00")).toBe("12:00 am");
    expect(lb.formatTime("12:30")).toBe("12:30 pm");
    expect(lb.formatTime("21:05")).toBe("9:05 pm");
  });
  it("open now, opens today, opens tomorrow, opens on a later day, late nights past midnight", () => {
    expect(at("2026-12-21T04:30:00Z")).toBe("Open now · closes 9:00 pm"); // Monday 10:00 in India
    expect(at("2026-12-21T02:30:00Z")).toBe("Closed · opens today at 9:00 am"); // Monday 08:00
    expect(at("2026-12-21T15:30:00Z")).toBe("Closed · opens tomorrow at 9:00 am"); // Monday 21:00: just closed
    expect(at("2026-12-24T15:30:00Z")).toBe("Closed · opens tomorrow at 6:00 pm"); // Thursday 21:00, Friday opens late
    expect(at("2026-12-25T19:30:00Z")).toBe("Open now · closes 2:00 am"); // Saturday 01:00: still Friday night
    expect(at("2026-12-25T20:30:00Z")).toBe("Closed · opens today at 9:00 am"); // Saturday 02:00
    expect(at("2026-12-26T16:30:00Z")).toBe("Closed · opens Monday at 9:00 am"); // Saturday 22:00, closed on Sunday
    expect(lb.openStatus(lb.parseHours(JSON.stringify(Array(7).fill({ closed: true }))), new Date()).label).toBe("Closed");
    expect(lb.openStatus([], new Date())).toEqual({ known: false, open: false, label: "" });
    // the same moment in another time zone
    expect(lb.openStatus(lb.parseHours(WEEK), new Date("2026-12-21T04:30:00Z"), "Europe/London").label).toBe("Closed · opens today at 9:00 am");
  });
});

describe("business-info: Google business data", () => {
  it("only valid values go in; the type falls back to LocalBusiness; closed days are left out", () => {
    const d = lb.businessJsonLd({ name: "  Sharma  Sweets ", type: "Bakery", phone: "98765 43210", address: "12 MG Road\nIndore", lat: "22.7196", lng: "75.8577", url: "https://sharmasweets.in", image: "javascript:alert(1)", priceRange: "₹₹", cuisine: "Indian sweets", hours: WEEK, sameAs: ["https://instagram.com/sharma", "http://insecure.example"] })!;
    expect(d).toMatchObject({ "@type": "Bakery", name: "Sharma Sweets", telephone: "+919876543210", address: { "@type": "PostalAddress", streetAddress: "12 MG Road Indore", addressCountry: "IN" }, geo: { latitude: 22.7196, longitude: 75.8577 }, url: "https://sharmasweets.in", priceRange: "₹₹", servesCuisine: "Indian sweets", sameAs: ["https://instagram.com/sharma"] });
    expect(d.image).toBeUndefined();
    const spec = d.openingHoursSpecification as { dayOfWeek: string; opens: string; closes: string }[];
    expect(spec.map((s) => s.dayOfWeek)).not.toContain("https://schema.org/Sunday");
    expect(spec).toHaveLength(6);
    expect(spec.find((s) => s.dayOfWeek.endsWith("Friday"))).toMatchObject({ opens: "18:00", closes: "02:00" });
    expect(lb.businessJsonLd({ name: "Raju Plumbers", type: "<script>", cuisine: "none" })).toEqual({ "@context": "https://schema.org", "@type": "LocalBusiness", name: "Raju Plumbers" });
    expect(lb.businessJsonLd({ name: "  " })).toBeNull();
  });
  it("no setting can close the script tag or start HTML, and the JSON stays the same", () => {
    const evil = { name: "</script><script>alert(1)</script> & <!-- \u2028" };
    const t = lb.jsonLdText(lb.businessJsonLd(evil));
    expect(t).not.toMatch(/[<>&\u2028]/);
    expect(JSON.parse(t).name).toBe(evil.name.replace(/\s+/g, " ").trim());
  });
});

describe("business-info: the components render", () => {
  const render = async (file: string, props: Record<string, unknown>) => renderToString(createElement((await h.import(file)).default, props));
  it("ContactBar: Call, WhatsApp and Directions when set, nothing at all when nothing is set", async () => {
    const html = await render("components/ContactBar.tsx", { phone: "98765 43210", address: "MG Road" });
    expect(html).toContain('href="tel:+919876543210"');
    expect(html).toContain("https://wa.me/919876543210?text=");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("maps/dir/?api=1&amp;destination=MG%20Road");
    expect(await render("components/ContactBar.tsx", { whatsapp: "9123456789" })).not.toContain("tel:");
    expect(await render("components/ContactBar.tsx", {})).toBe("");
  });
  it("BusinessJsonLd writes escaped schema.org data; HoursTable lists the week Monday first", async () => {
    const ld = await render("components/BusinessJsonLd.tsx", { name: "</script><img src=x onerror=alert(1)>", hours: WEEK });
    expect(ld.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(ld.match(/<\/script>/g)).toHaveLength(1);
    expect(ld).not.toContain("<img");
    expect(await render("components/BusinessJsonLd.tsx", {})).toBe("");
    const table = await render("components/HoursTable.tsx", { hours: WEEK });
    const days = [...table.matchAll(/<th[^>]*>(\w+)/g)].map((m) => m[1]);
    expect(days).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
    expect(table).toContain("6:00 pm – 2:00 am");
    expect(table).toContain("Closed");
    expect(await render("components/HoursTable.tsx", { hours: "" })).toBe("");
    expect(await render("components/OpenNow.tsx", { hours: WEEK })).toBe(""); // worked out in the browser, after loading
  });
  it("HoursEditor shows suggestions until hours are saved, one row per day", async () => {
    const html = await render("components/admin/HoursEditor.tsx", { value: "", onChange: () => {} });
    expect(html).toContain("Not set yet");
    expect(html.match(/type="time"/g)).toHaveLength(14);
    const saved = await render("components/admin/HoursEditor.tsx", { value: WEEK, onChange: () => {} });
    expect(saved).not.toContain("Not set yet");
    expect(saved.match(/type="time"/g)).toHaveLength(12); // Sunday is closed
  });
});
