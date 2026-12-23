// A local business's contact links, opening hours and Google business data. Written by Build_Core, not by the AI.
// Pure: runs in the browser and on the server. The values come from the site settings (GET /api/settings):
//   contact.phone, contact.whatsapp, contact.address, contact.lat, contact.lng, business.hours, business.type, business.priceRange
// business.hours is the weekly hours as JSON text: 7 days, Sunday first, e.g. [{"closed":true},{"open":"09:00","close":"21:00"}, ...].
// A day may close after midnight ({"open":"18:00","close":"02:00"}). Times are in the business's time zone (India time by default).

export type DayHours = { closed?: boolean; open?: string; close?: string };
/** 7 days, index 0 = Sunday; an empty list means "not set". */
export type WeekHours = DayHours[];

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** The order a week is shown in (Monday first). */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The digits of a phone number in international form (no "+"), or "" when it is not one. 10 digits get the country code. */
export function phoneDigits(phone: unknown, countryCode = "91"): string {
  let d = String(phone ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1); // 0 98xxxxxxxx (trunk prefix)
  if (d.length === 10) d = countryCode + d;
  return d.length >= 11 && d.length <= 15 ? d : "";
}

/** A WhatsApp chat link (https://wa.me/...), with an optional first message; "" when the number is not valid. */
export function whatsappUrl(phone: unknown, message?: string): string {
  const d = phoneDigits(phone);
  if (!d) return "";
  const text = String(message ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  return "https://wa.me/" + d + (text ? "?text=" + encodeURIComponent(text) : "");
}

/** A tap-to-call link (tel:+91...), or "" when the number is not valid. */
export function telUrl(phone: unknown): string {
  const d = phoneDigits(phone);
  return d ? "tel:+" + d : "";
}

/** Google Maps directions to the business (coordinates when valid, else the address); "" when neither is set. An address alone works too. */
export function directionsLink(where: { address?: unknown; lat?: unknown; lng?: unknown } | string | null | undefined): string {
  const o = typeof where === "string" ? { address: where } : where ?? {};
  const lat = Number(o.lat);
  const lng = Number(o.lng);
  const hasCoords = o.lat !== "" && o.lng !== "" && o.lat != null && o.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  const dest = hasCoords ? lat.toFixed(6) + "," + lng.toFixed(6) : String(o.address ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  return dest ? "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(dest) : "";
}

/** The weekly hours from the setting (JSON text or a list). Anything broken means "not set" ([]); a broken day counts as closed. */
export function parseHours(raw: unknown): WeekHours {
  let v: unknown = raw;
  if (typeof v === "string") {
    if (!v.trim()) return [];
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v) || v.length !== 7) return [];
  return v.map((d) => {
    if (!d || typeof d !== "object" || (d as DayHours).closed) return { closed: true };
    const open = String((d as DayHours).open ?? "");
    const close = String((d as DayHours).close ?? "");
    return TIME.test(open) && TIME.test(close) && open !== close ? { open, close } : { closed: true };
  });
}

export const hoursText = (hours: WeekHours): string => JSON.stringify(hours);

/** "09:00" -> "9:00 am", "21:30" -> "9:30 pm", "00:00" -> "12:00 am". */
export function formatTime(t: string): string {
  if (!TIME.test(t)) return t;
  const h = Number(t.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${t.slice(3, 5)} ${h < 12 ? "am" : "pm"}`;
}

/** The day of the week (0 = Sunday) and the minute of the day of a moment, in the business's time zone. */
export function localTime(now: Date, timeZone = DEFAULT_TIME_ZONE): { day: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")), minute: (Number(get("hour")) % 24) * 60 + Number(get("minute")) };
}

export type OpenStatus = { known: boolean; open: boolean; label: string };

/** "Open now · closes 9:00 pm", "Closed · opens tomorrow at 9:00 am" ... (known: false when no hours are set). */
export function openStatus(hours: WeekHours, now: Date = new Date(), timeZone = DEFAULT_TIME_ZONE): OpenStatus {
  if (hours.length !== 7) return { known: false, open: false, label: "" };
  const { day, minute } = localTime(now, timeZone);
  const span = (d: number) => {
    const h = hours[(d + 7) % 7];
    if (h.closed || !h.open || !h.close) return null;
    const o = minutesOf(h.open);
    const c = minutesOf(h.close);
    return { o, c: c <= o ? c + 1440 : c, h };
  };
  const yesterday = span(day - 1);
  if (yesterday && yesterday.c > 1440 && minute < yesterday.c - 1440) return { known: true, open: true, label: `Open now · closes ${formatTime(yesterday.h.close!)}` };
  const today = span(day);
  if (today && minute >= today.o && minute < today.c) return { known: true, open: true, label: `Open now · closes ${formatTime(today.h.close!)}` };
  if (today && minute < today.o) return { known: true, open: false, label: `Closed · opens today at ${formatTime(today.h.open!)}` };
  for (let i = 1; i <= 7; i++) {
    const next = span(day + i);
    if (next) return { known: true, open: false, label: `Closed · opens ${i === 1 ? "tomorrow" : DAYS[(day + i) % 7]} at ${formatTime(next.h.open!)}` };
  }
  return { known: true, open: false, label: "Closed" };
}

// ------------------------------------------------------------------------------------------- Google business data (schema.org)
/** schema.org types a small business can choose (business.type); anything else becomes LocalBusiness. */
export const BUSINESS_TYPES = [
  "LocalBusiness",
  "Restaurant",
  "CafeOrCoffeeShop",
  "Bakery",
  "FastFoodRestaurant",
  "Store",
  "GroceryStore",
  "ClothingStore",
  "ElectronicsStore",
  "BeautySalon",
  "HairSalon",
  "HealthClub",
  "AutoRepair",
  "Electrician",
  "Plumber",
  "HousePainter",
  "DryCleaningOrLaundry",
  "ProfessionalService",
  "TravelAgency",
  "Florist",
] as const;
const FOOD_TYPES = new Set(["Restaurant", "CafeOrCoffeeShop", "Bakery", "FastFoodRestaurant"]);

export type BusinessInfo = {
  name?: unknown;
  type?: unknown;
  phone?: unknown;
  address?: unknown;
  lat?: unknown;
  lng?: unknown;
  url?: unknown;
  image?: unknown;
  priceRange?: unknown;
  cuisine?: unknown;
  hours?: unknown;
  sameAs?: unknown[];
  country?: string;
};

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const httpsUrl = (v: unknown) => {
  const s = text(v, 500);
  try {
    return new URL(s).protocol === "https:" ? s : "";
  } catch {
    return "";
  }
};

/** The business as schema.org data for Google search and Maps, or null without a name. */
export function businessJsonLd(b: BusinessInfo): Record<string, unknown> | null {
  const name = text(b.name, 120);
  if (!name) return null;
  const type = (BUSINESS_TYPES as readonly string[]).includes(String(b.type)) ? String(b.type) : "LocalBusiness";
  const out: Record<string, unknown> = { "@context": "https://schema.org", "@type": type, name };
  const phone = phoneDigits(b.phone);
  if (phone) out.telephone = "+" + phone;
  const address = text(b.address, 300);
  if (address) out.address = { "@type": "PostalAddress", streetAddress: address, addressCountry: b.country ?? "IN" };
  const lat = Number(b.lat);
  const lng = Number(b.lng);
  if (b.lat !== "" && b.lng !== "" && b.lat != null && b.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) out.geo = { "@type": "GeoCoordinates", latitude: lat, longitude: lng };
  const url = httpsUrl(b.url);
  if (url) out.url = url;
  const image = httpsUrl(b.image);
  if (image) out.image = image;
  const price = text(b.priceRange, 20);
  if (price) out.priceRange = price;
  const cuisine = text(b.cuisine, 80);
  if (cuisine && FOOD_TYPES.has(type)) out.servesCuisine = cuisine;
  const hours = parseHours(b.hours);
  const spec = hours.flatMap((h, d) => (h.closed ? [] : [{ "@type": "OpeningHoursSpecification", dayOfWeek: "https://schema.org/" + DAYS[d], opens: h.open, closes: h.close }]));
  if (spec.length) out.openingHoursSpecification = spec;
  const same = (b.sameAs ?? []).map(httpsUrl).filter(Boolean).slice(0, 5);
  if (same.length) out.sameAs = same;
  return out;
}

/** JSON for a <script type="application/ld+json">: nothing in it can end the script tag or start HTML. */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
