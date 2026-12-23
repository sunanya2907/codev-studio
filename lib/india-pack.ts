import "server-only";
// India pack (Phase 4a): what a website for India needs. Money in paise, GST, UPI, invoices, PIN codes, Indian time and the DPDP privacy
// texts are real, tested files that are written into the generated project BY CODE, never by the AI; the AI only gets INDIA_RULES,
// which tell it how to use them.
//
// The files are kept below as text (String.raw: what you read is exactly what the website gets, so no backticks and no ${ in them).
// tests/india-pack.test.ts compiles them with strict settings and runs every function. How to connect the pack to the agents and the
// build: docs/handoff-phase4.md.
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";

// ---------------------------------------------------------------------------------------------------------------- is it for India?

// Sure signs: nobody writes these about a website for another country.
const SURE =
  /₹|\bINR\b|\b(?:gstin|cgst|sgst|igst|utgst|upi|aadhaa?r|digilocker|fssai|udyam|ondc|dpdp|phonepe|paytm|bhim|kirana|upsc|iit[- ]jee)\b|\bpan (?:card|number)\b|(?:^|[^\d+])\+91(?=[\s-]?[6-9]|\b)/i;
// Text in an Indian script (Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam) that does not name
// Nepal, Bangladesh or Sri Lanka, where some of them are used too.
const INDIAN_SCRIPT = /[\u0900-\u0D7F]/;
const NEIGHBOUR_IN_SCRIPT = /नेपाल|काठमा|বাংলাদেশ|ঢাকা|இலங்கை|கொழும்பு/;
const COUNTRY = /\b(?:india|bharat|hindustan)\b/i;
// "India pale ale" is a beer and the East India Company is history.
const NOT_THE_COUNTRY = /\bindia(?:n)?[ -]pale[ -]ales?\b|\beast india company\b|\b(?:west|american|native|red) indians?\b|\bindian ocean\b/gi;

const PLACES =
  "andhra pradesh|arunachal(?: pradesh)?|assam|bihar|chhattisgarh|goa|gujarat|haryana|himachal(?: pradesh)?|jharkhand|karnataka|kerala|madhya pradesh|maharashtra|" +
  "manipur|meghalaya|mizoram|nagaland|odisha|orissa|rajasthan|sikkim|tamil ?nadu|telangana|tripura|uttar pradesh|uttarakhand|west bengal|jammu|kashmir|ladakh|" +
  "puducherry|pondicherry|lakshadweep|andaman|new delhi|delhi(?: ncr)?|mumbai|bombay|bengaluru|bangalore|chennai|kolkata|calcutta|pune|ahmedabad|jaipur|lucknow|" +
  "kanpur|nagpur|indore|bhopal|patna|vadodara|baroda|ludhiana|agra|nashik|faridabad|gurgaon|gurugram|noida|ghaziabad|rajkot|varanasi|amritsar|ranchi|coimbatore|" +
  "kochi|cochin|visakhapatnam|vizag|vijayawada|madurai|mysuru|mysore|thiruvananthapuram|trivandrum|guwahati|chandigarh|dehradun|jodhpur|udaipur|raipur|mangaluru|" +
  "mangalore|hubli|tiruchirappalli|trichy|jabalpur|gwalior|meerut|jalandhar|bhubaneswar|cuttack|shimla|manali|srinagar|rishikesh|haridwar|thane|surat|kozhikode|" +
  "thrissur|siliguri|warangal|tirupati|aurangabad|prayagraj|allahabad|bareilly|aligarh|moradabad|jamshedpur|dhanbad|bikaner|ajmer|panaji|darjeeling|ooty|munnar";
// Words that other countries use too (GST: Australia, Canada, Singapore; rupees: Pakistan, Nepal, Sri Lanka; CBSE schools: the Gulf ...).
const SHARED =
  /\b(?:indians?|gst|rupees?|rupaye|lakhs?|crores?|pin[- ]?codes?|razorpay|cbse|icse|jee|neet (?:exam|coaching|aspirants?|preparation|students?|ug|pg)|hindi|hinglish|marathi|tamil|telugu|kannada|malayalam|gujarati|punjabi|bengali|odia|diwali|rakhi|mithai|tiffin|dhabas?|sarees?|lehengas?|kurt[ai]s?|salwar|khadi|mehe?ndi|panchayat)\b|\brs\.? ?\d/i;
const DOOR_PIN = /\bpin[- ]?codes?\b(?=[^.]{0,40}\b(?:lock|unlock|login|log in|door|screen|sim|atm)\b)|\b(?:lock|unlock|login|log in|door|screen|sim|atm|[46][- ]digit)\b[^.]{0,30}\bpin[- ]?codes?\b/i;

const ABROAD =
  "u\\.?s\\.?a|united states|america|u\\.?k|united kingdom|england|scotland|wales|britain|london|manchester|birmingham|leicester|europe|australia|sydney|melbourne|brisbane|perth|" +
  "new zealand|auckland|canada|toronto|vancouver|brampton|ontario|singapore|malaysia|kuala lumpur|dubai|abu dhabi|uae|qatar|doha|saudi arabia|kuwait|oman|bahrain|" +
  "pakistan|karachi|lahore|islamabad|rawalpindi|sindh|nepal|kathmandu|pokhara|sri lanka|colombo|bangladesh|dhaka|maldives|mauritius|germany|berlin|france|paris|japan|tokyo|" +
  "south africa|kenya|nairobi|new york|new jersey|california|texas|chicago|indonesia|thailand|bangkok";
const ABROAD_WORD = new RegExp(`\\b(?:${ABROAD}|american|british|australian|canadian|pakistani|nepali|nepalese|sri lankan|bangladeshi|pkr|npr|lkr|bdt|aud|sgd)\\b`, "i");
const PAKISTAN = /\b(?:pakistani?s?|pkr|karachi|lahore|islamabad|rawalpindi|sindh)\b/i;
const AT = "\\b(?:in|at|near|around|across|from|for|serving|throughout)\\s+(?:the\\s+)?(?:[a-z]+,\\s*)?";
const INDIAN_PLACE = new RegExp(`\\b(?:${PLACES})\\b`, "i");
const LOCATED_IN_INDIA = new RegExp(`${AT}(?:india|bharat|${PLACES})\\b`, "i");
const LOCATED_ABROAD = new RegExp(`${AT}(?:${ABROAD})\\b`, "i");
// "Tours of Agra for visitors from Europe": the visitors come from there, the business is not there.
const GUESTS_FROM = /\b(?:visitors|tourists|guests|travell?ers|patients|students|customers|clients|people) from\b/gi;
// "US" only in capitals: "contact us" is not a country.
const IN_THE_US = /\b(?:in|across|for|from) (?:the )?US\b|\bUSD\b/;

/**
 * True for an idea that targets India. A sure sign (₹, UPI, GSTIN, +91, an Indian script ...) decides; a place in India counts unless
 * the business is somewhere else ("a Kerala restaurant in London"); words other countries use too (GST, rupees, lakh, Hindi ...) count
 * only when no other country is named.
 */
export function isIndiaIdea(text: string): boolean {
  let t = String(text ?? "").replace(NOT_THE_COUNTRY, " ").replace(GUESTS_FROM, "guests ");
  if (SURE.test(t) || (INDIAN_SCRIPT.test(t) && !NEIGHBOUR_IN_SCRIPT.test(t))) return true;
  if (!PAKISTAN.test(t)) t = t.replace(/\b(?:punjab|hyderabad)\b/gi, "Delhi"); // both countries have one: India's, unless Pakistan is named
  const abroad = LOCATED_ABROAD.test(t) || IN_THE_US.test(t);
  if (COUNTRY.test(t) || INDIAN_PLACE.test(t)) return !abroad || LOCATED_IN_INDIA.test(t);
  if (abroad || ABROAD_WORD.test(t)) return false;
  return SHARED.test(DOOR_PIN.test(t) ? t.replace(/\bpin[- ]?codes?\b/gi, " ") : t);
}

// ----------------------------------------------------------------------------------------------------------------- rules for the AI

/** The prompt block for the agents of a website for India. */
export const INDIA_RULES = `
INDIA RULES (this website is for India). These files are written by code and already tested; import them, never write or change them: lib/india.ts, lib/upi.ts, lib/qr.ts, components/UpiQr.tsx, lib/invoice.ts, app/privacy/dpdp.ts.
- MONEY: the currency is INR. Every price, fee, discount and total is an Int in PAISE (₹499 is 49900); keep the field names price and total. Show every amount with formatINR(paise) from "@/lib/india" (₹1,23,456.00), never with "₹" + number, toFixed or Intl. Forms take rupees: rupeesToPaise(text) returns whole paise, or null when the text is not an amount.
- ADDRESS, PHONE, DATES (functions from "@/lib/india"): address forms have a mobile number, a six-digit PIN code and the state as a select filled from INDIAN_STATES (value = its name). The server checks them again: validIndianMobile (store normalizeIndianMobile(value)), validPincode, and findIndianState(value), which is null for an unknown state (store its name). Show dates and times with toIST(date, "datetime" | "date" | "time").
- BUSINESS DETAILS are more keys of the site settings on /admin/content: business.legalName, business.address, business.state (a select, the state's name), business.gstin (empty when not registered), payment.upiId, privacy.officerName, privacy.officerEmail. PUT /api/admin/settings refuses a wrong business.gstin (validGSTIN) or payment.upiId (validVPA from "@/lib/upi") with a clear message; an empty value is always fine.
- GST (only when customers pay for something): prices include GST. Everything that is sold has gstRate Float @default(0) (percent) and hsn String? (HSN/SAC code: text up to 20 characters, no other check), edited in its admin form with the hint "Ask your accountant for the GST rate and the HSN/SAC code"; order lines copy both at the moment of the order, like the price. Never work out GST yourself.
- INVOICE (only when customers pay for something): GET /api/<things>/[id]/invoice, for the customer it belongs to and for admins (404 for anyone else, 409 while the record is PENDING or CANCELLED). It returns a web page, not JSON:
  import { buildInvoice, INVOICE_HEADERS, invoiceSeller, issueInvoice, renderInvoiceHtml } from "@/lib/invoice";
  const invoice = await issueInvoice(db, { reference: "order:" + order.id, userId: order.userId }, (number, date) => buildInvoice({ number, date, seller: invoiceSeller(settings), buyer: { name, address, state, pincode, gstin, phone, email }, items: [{ name, hsn, quantity, unitPrice, gstRate }], charged: order.total }));
  return new Response(renderInvoiceHtml(invoice, { owner: user.role === "ADMIN" }), { headers: INVOICE_HEADERS });
  settings = all SiteSetting rows as { key: value }. A delivery charge is one more item, a coupon is discount (paise): the invoice is refused when it does not come to exactly charged. For services done at the business (clinic, salon, gym, restaurant, hotel, event) also pass placeOfSupply: the business state. Keep the issueInvoice call in one helper (lib/record-invoice.ts): the admin route that sets SHIPPED (services: COMPLETED) calls it first, because the invoice must exist by then, and answers 409 "Please check the business details on /admin/content" when it throws. A business customer can add a GSTIN on the detail page until the invoice exists: POST /api/<things>/[id]/gstin { gstin } (validGSTIN, saved as buyerGstin String?); the request that creates the order stays as it is. The detail page and the admin list link the invoice: <a href={"/api/orders/" + id + "/invoice"} target="_blank" rel="noopener noreferrer">Invoice</a>. The models Invoice and InvoiceCounter are added by code: do NOT define them.
- UPI (only when customers pay for something): while the record is PENDING and payment.upiId is set, its detail page shows import UpiQr from "@/components/UpiQr"; <UpiQr vpa={settings["payment.upiId"]} name={settings["business.legalName"] || settings["site.name"]} amountPaise={order.total} note={"Order " + order.id.slice(-6)} reference={order.id} /> below the online payment, with the text "We confirm your order when the payment has arrived". A UPI link or QR code is NEVER proof of payment: the record stays PENDING until the payment gateway confirms it, or until an admin presses "Money received" (admin route only, after a dialog "Have you seen this amount in your bank account or UPI app?"). Never set PAID because of a customer's button, transaction number (UTR) or screenshot.
- PRIVACY (Digital Personal Data Protection Act, 2023), functions from "@/app/privacy/dpdp": const info = dpdpInfo(settings, { purposes: [{ purpose: "deliver your orders", data: ["name", "address"], keep, optional }], sharedWith: [{ who, why }], updated: "2026-12-20" }) with the real purposes, everyone who gets data (payment, delivery, hosting, e-mail companies) and the date of today. /privacy shows dpdpNotice(info): title, updated and sections (heading, text[], list[]) as normal React text. /register has one checkbox per purpose with label and details of dpdpConsent(info, purpose), never ticked beforehand, required only when the service cannot work without it. The register request stays { name, email, password }; after it succeeded the page sends POST /api/consents { purpose, text } for each ticked box (text = record of dpdpConsent), saved as Consent (userId, purpose, text, givenAt, withdrawnAt DateTime?). /account/privacy (signed in) lists the user's consents, withdraws one with a single click (PATCH /api/consents/[id] { withdraw: true }) and sends a request for a copy, a correction or deletion of the data (POST /api/privacy-requests { kind, message }), which admins see and close on /admin/privacy. Send offers only to users whose consent to them is not withdrawn. /admin/content shows DPDP_OWNER_NOTE and the list dpdpMissing(settings) to the owner, never to visitors.
- Never write that the site is "GST compliant", "DPDP compliant" or approved by anyone.`;

/** Prisma models the invoices need (added to the schema by code). */
export const INDIA_MODELS = `model InvoiceCounter {
  series String @id
  last   Int
}

model Invoice {
  id        String   @id @default(cuid())
  number    String   @unique
  reference String   @unique
  userId    String?
  data      String   @db.Text
  createdAt DateTime @default(now())

  @@index([userId])
}`;

// ------------------------------------------------------------------------------------------------------- the files of the website

const INDIA_TS = String.raw`// India helpers for this site: rupees and paise, PIN codes, mobile numbers, PAN, GSTIN, GST and Indian time.
// Written by Build_Core, not by the AI. Invoices and payments depend on this file: change it only if you know what you are doing.
//
// Money is always a WHOLE NUMBER OF PAISE (₹1 = 100 paise, so ₹499.50 is 49950), never a decimal number: for a computer
// 0.1 + 0.2 is not 0.3, and GST has to be right to the paisa. A function that gets anything else stops with an error, it never guesses.

const asText = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

// ---- Money -------------------------------------------------------------------------------------------------------------------

/** Stops with an error unless the amount is a whole number of paise. */
export function assertPaise(paise: number, what = "amount"): void {
  if (!Number.isSafeInteger(paise)) {
    throw new RangeError(what + " must be a whole number of paise, for example 49950 for ₹499.50 (got " + String(paise) + ")");
  }
}

/** Indian digit grouping: "12345678" -> "1,23,45,678". */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  return digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + digits.slice(-3);
}

/** 12345600 -> "₹1,23,456.00". Takes whole paise. A refund (negative amount) is shown as "-₹500.00". */
export function formatINR(paise: number): string {
  assertPaise(paise);
  const abs = Math.abs(paise);
  const rest = abs % 100;
  return (paise < 0 ? "-" : "") + "₹" + groupIndian(String((abs - rest) / 100)) + "." + String(rest).padStart(2, "0");
}

// "499", "499.5", "1,23,456.50" (Indian grouping), "123,456.50", "₹ 499", "Rs. 499/-". A comma in any other place is refused:
// "1,50" could mean 1.50 or 150.
const AMOUNT = /^(-)?\s*(?:₹|rs\.?|inr)?\s*(\d+|\d{1,2}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?(?:\/-)?$/i;

/**
 * Reads an amount in rupees exactly as it is written: "1,23,456.5" -> 12345650, 499.99 -> 49999.
 * Gives null when it is not an amount or has more than two decimals. For form input and for Decimal prices from the database.
 */
export function rupeesToPaise(rupees: unknown): number | null {
  const m = AMOUNT.exec(rupees === null || rupees === undefined ? "" : String(rupees).trim());
  if (!m) return null;
  const paise = Number(m[2].replace(/,/g, "")) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(paise)) return null;
  return m[1] && paise > 0 ? -paise : paise;
}

// ---- Addresses, phone numbers and tax numbers ---------------------------------------------------------------------------------

/** A PIN code: six digits, the first is never 0. "560 001" is fine too. */
export function validPincode(pincode: unknown): boolean {
  return /^[1-9]\d{2} ?\d{3}$/.test(asText(pincode));
}

/** "98765 43210", "09876543210", "+91-9876543210" -> "+919876543210". null when it is not an Indian mobile number. */
export function normalizeIndianMobile(mobile: unknown): string | null {
  const s = asText(mobile);
  if (!/^\+?[\d\s-]+$/.test(s)) return null;
  const m = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(s.replace(/[\s-]/g, ""));
  return m ? "+91" + m[1] : null;
}

/** An Indian mobile number: ten digits starting with 6, 7, 8 or 9, with or without +91. */
export function validIndianMobile(mobile: unknown): boolean {
  return normalizeIndianMobile(mobile) !== null;
}

// Letters 1-3: any. Letter 4: who holds it (P person, C company, H family, F firm, A/B/G/J/K/L/T others). Letter 5: any.
// Then a number from 0001 to 9999 and a letter.
const PAN = /^[A-Z]{3}[ABCFGHJKLPT][A-Z](?!0000)\d{4}[A-Z]$/;

/** A PAN has the right form. (Only the tax department knows whether it was really issued.) Small letters are accepted. */
export function validPAN(pan: unknown): boolean {
  return PAN.test(asText(pan).toUpperCase());
}

export type IndianState = {
  /** the two-digit GST state code, e.g. "27" */
  code: string;
  name: string;
  /** true for a union territory */
  ut: boolean;
  /** the local half of GST there: SGST, or UTGST in the five union territories without a legislature of their own */
  localTax: "SGST" | "UTGST";
};

const state = (code: string, name: string): IndianState => ({ code, name, ut: false, localTax: "SGST" });
const territory = (code: string, name: string, localTax: "SGST" | "UTGST"): IndianState => ({ code, name, ut: true, localTax });

/** The 28 states and 8 union territories with their GST state codes. (25 and 28 are old codes and no longer used.) */
export const INDIAN_STATES: readonly IndianState[] = [
  territory("01", "Jammu and Kashmir", "SGST"),
  state("02", "Himachal Pradesh"),
  state("03", "Punjab"),
  territory("04", "Chandigarh", "UTGST"),
  state("05", "Uttarakhand"),
  state("06", "Haryana"),
  territory("07", "Delhi", "SGST"),
  state("08", "Rajasthan"),
  state("09", "Uttar Pradesh"),
  state("10", "Bihar"),
  state("11", "Sikkim"),
  state("12", "Arunachal Pradesh"),
  state("13", "Nagaland"),
  state("14", "Manipur"),
  state("15", "Mizoram"),
  state("16", "Tripura"),
  state("17", "Meghalaya"),
  state("18", "Assam"),
  state("19", "West Bengal"),
  state("20", "Jharkhand"),
  state("21", "Odisha"),
  state("22", "Chhattisgarh"),
  state("23", "Madhya Pradesh"),
  state("24", "Gujarat"),
  territory("26", "Dadra and Nagar Haveli and Daman and Diu", "UTGST"),
  state("27", "Maharashtra"),
  state("29", "Karnataka"),
  state("30", "Goa"),
  territory("31", "Lakshadweep", "UTGST"),
  state("32", "Kerala"),
  state("33", "Tamil Nadu"),
  territory("34", "Puducherry", "SGST"),
  territory("35", "Andaman and Nicobar Islands", "UTGST"),
  state("36", "Telangana"),
  state("37", "Andhra Pradesh"),
  territory("38", "Ladakh", "UTGST"),
];

const stateKey = (s: string): string => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");

// Older names and spellings people still use.
const OTHER_NAMES: Record<string, string> = {
  newdelhi: "07",
  nctofdelhi: "07",
  uttaranchal: "05",
  orissa: "21",
  chattisgarh: "22",
  pondicherry: "34",
  telengana: "36",
  jandk: "01",
  andamanandnicobar: "35",
  dadraandnagarhaveli: "26",
  damananddiu: "26",
};

const BY_KEY = new Map<string, IndianState>();
for (const s of INDIAN_STATES) BY_KEY.set(stateKey(s.name), s).set(s.code, s);
for (const [name, code] of Object.entries(OTHER_NAMES)) BY_KEY.set(name, BY_KEY.get(code)!);

/** Finds a state by its GST code ("27", 7) or its name ("maharashtra", "Tamilnadu"). null when there is no such state. */
export function findIndianState(codeOrName: unknown): IndianState | null {
  const key = stateKey(asText(codeOrName));
  return BY_KEY.get(/^\d$/.test(key) ? "0" + key : key) ?? null;
}

function needState(codeOrName: string, what: string): IndianState {
  const s = findIndianState(codeOrName);
  if (!s) throw new RangeError(what + " is not an Indian state or union territory: " + JSON.stringify(codeOrName));
  return s;
}

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The last character of a GSTIN, worked out from the first 14 (a check sum over 36 characters). */
function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(first14.charAt(i)) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS.charAt((36 - (sum % 36)) % 36);
}

/**
 * A GSTIN is written correctly: state code, PAN, registration number, "Z" and a check character that catches typing mistakes.
 * It does not prove that the number is registered or active: that is checked on the GST portal (gst.gov.in, "Search Taxpayer").
 */
export function validGSTIN(gstin: unknown): boolean {
  const g = asText(gstin).toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  const code = g.slice(0, 2);
  if (code !== "97" && !INDIAN_STATES.some((s) => s.code === code)) return false; // 97 is "Other Territory" (at sea)
  return PAN.test(g.slice(2, 12)) && gstinCheckCharacter(g) === g.charAt(14);
}

// ---- GST ----------------------------------------------------------------------------------------------------------------------

export type GstSplit = { cgst: number; sgst: number; igst: number };

/** 18 -> 1800 (hundredths of a percent), so that rates such as 0.25 % stay exact. */
function rateInHundredths(ratePercent: number): number {
  const r = Math.round(ratePercent * 100);
  if (!(ratePercent >= 0 && ratePercent <= 100) || Math.abs(ratePercent * 100 - r) > 1e-6) {
    throw new RangeError("the GST rate must be a percentage from 0 to 100 with at most two decimals (got " + String(ratePercent) + ")");
  }
  return r;
}

/**
 * amount x factor / divisor, rounded to a whole paisa: less than half is dropped, half or more counts as one (the same for a refund,
 * so a refund always cancels its sale). Worked out with BigInt, so the result is exact for every amount.
 */
export function shareOf(amountPaise: number, factor: number, divisor: number): number {
  assertPaise(amountPaise);
  const twice = BigInt(2) * BigInt(Math.abs(amountPaise)) * BigInt(factor);
  const result = Number((twice + BigInt(divisor)) / (BigInt(2) * BigInt(divisor)));
  assertPaise(result, "the result");
  return amountPaise < 0 && result > 0 ? -result : result;
}

/**
 * GST on a price WITHOUT GST. Same state: CGST + SGST, half each. Different states: IGST. States are GST codes or names; the buyer's
 * state is the place of supply (for goods: where they are delivered; for pick-up at the shop: the seller's own state).
 *
 * Rounding: every tax amount is rounded to the paisa on its own, and CGST and SGST are always equal, as tax invoices need them. So two
 * halves can differ from the IGST on the same price by one paisa. The total to pay is always amount + cgst + sgst + igst, exactly.
 */
export function gstSplit(amountPaise: number, ratePercent: number, sellerState: string, buyerState: string): GstSplit {
  const rate = rateInHundredths(ratePercent);
  const same = needState(sellerState, "the seller's state").code === needState(buyerState, "the buyer's state").code;
  if (!same) return { cgst: 0, sgst: 0, igst: shareOf(amountPaise, rate, 10000) };
  const half = shareOf(amountPaise, rate, 20000);
  return { cgst: half, sgst: half, igst: 0 };
}

/**
 * The GST inside a price that already INCLUDES it (how shops show prices). taxable + cgst + sgst + igst is exactly the price, so the
 * invoice always adds up to what the customer paid.
 */
export function gstFromInclusive(pricePaise: number, ratePercent: number, sellerState: string, buyerState: string): GstSplit & { taxable: number } {
  const rate = rateInHundredths(ratePercent);
  const same = needState(sellerState, "the seller's state").code === needState(buyerState, "the buyer's state").code;
  if (!same) {
    const igst = shareOf(pricePaise, rate, 10000 + rate);
    return { taxable: pricePaise - igst, cgst: 0, sgst: 0, igst };
  }
  const half = shareOf(pricePaise, rate, 2 * (10000 + rate));
  return { taxable: pricePaise - 2 * half, cgst: half, sgst: half, igst: 0 };
}

// ---- Dates (Indian Standard Time) ---------------------------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MS = 330 * 60 * 1000; // India has one time zone, UTC+05:30, and no summer time

/** Year, month (1-12), day, hour and minute in India, wherever the server or the visitor is. */
export function istParts(date: Date | string | number): { year: number; month: number; day: number; hour: number; minute: number } {
  const t = new Date(date).getTime();
  if (!Number.isFinite(t)) throw new RangeError("not a valid date: " + String(date));
  const d = new Date(t + IST_OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

/**
 * A date for people in India: "20 Dec 2026, 8:45 PM"; with "date" only "20 Dec 2026", with "time" only "8:45 PM". The server and the
 * browser always write the same text. An unreadable date gives "" (an empty place on the page instead of a broken page).
 */
export function toIST(date: Date | string | number, show: "datetime" | "date" | "time" = "datetime"): string {
  if (!Number.isFinite(new Date(date).getTime())) return "";
  const p = istParts(date);
  const day = p.day + " " + MONTHS[p.month - 1] + " " + p.year;
  const time = (p.hour % 12 || 12) + ":" + String(p.minute).padStart(2, "0") + (p.hour < 12 ? " AM" : " PM");
  return show === "date" ? day : show === "time" ? time : day + ", " + time;
}

/** The Indian financial year (1 April to 31 March, Indian time) of a date: "2026-27". */
export function financialYear(date: Date | string | number): string {
  const { year, month } = istParts(date);
  const start = month >= 4 ? year : year - 1;
  return start + "-" + String((start + 1) % 100).padStart(2, "0");
}
`;

const UPI_TS = String.raw`// "Pay with any UPI app": the link behind the UPI button and the UPI QR code (components/UpiQr.tsx).
// Written by Build_Core, not by the AI.
//
// A UPI LINK IS A REQUEST TO PAY, NEVER PROOF OF PAYMENT. The UPI app does not tell this website whether money was sent, and anyone
// can open the page without paying. An order becomes PAID only when
//   - the payment gateway (Razorpay, Stripe) has confirmed it to the server, or
//   - the owner has seen the money in the bank account or UPI app and confirms the order by hand in the admin area.
// Never because the customer pressed a button, typed a transaction number (UTR) or sent a screenshot: all of these can be faked.
//
// The link follows NPCI's "UPI Linking Specifications": every value is percent-encoded (a space is %20, never "+"), the amount has two
// decimals and the customer cannot change it in the app. Fields only a bank can issue (merchant code, signature) are left out.
//
// Use a BUSINESS UPI ID from your bank or payment app and try it with a small amount first: some UPI apps refuse links to personal
// UPI IDs, or larger amounts from a saved picture of a QR code.
import { assertPaise } from "@/lib/india";

/** Shown to the customer next to every UPI button and QR code. */
export const UPI_NOT_PROOF = "Your payment is confirmed only after we have checked that the money arrived. Opening the app or scanning the code does not confirm it.";

// name@bank ("shop@okaxis", "98765.43210@ybl") or account@IFSC.ifsc.npci. An e-mail address ("me@gmail.com") is not a UPI ID.
const VPA = /^[A-Za-z0-9][A-Za-z0-9._-]{1,255}@(?:[A-Za-z][A-Za-z0-9]{1,63}|[A-Za-z]{4}0[A-Za-z0-9]{6}\.ifsc\.npci)$/;

/** The UPI ID (VPA) is written correctly. Whether it exists, and whose it is, only the UPI app shows. */
export function validVPA(vpa: unknown): boolean {
  return typeof vpa === "string" && VPA.test(vpa.trim());
}

/** One line of text without control characters, cut after max characters (never in the middle of an emoji or a letter pair). */
function clean(value: unknown, max: number): string {
  const text = Array.from(String(value ?? "").normalize("NFC"))
    .filter((c) => !/^[\uD800-\uDFFF]$/.test(c)) // half of a broken emoji cannot be encoded
    .join("")
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028-\u202E\u2066-\u2069]/g, " ") // line breaks, and characters that turn text around
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(text).slice(0, max).join("").trim();
}

/** Percent-encodes one value. encodeURIComponent leaves ! ' ( ) * as they are, although they are reserved characters in a URL. */
const encode = (value: string): string => encodeURIComponent(value).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export type UpiRequest = {
  /** the UPI ID that receives the money, e.g. "myshop@okaxis" */
  vpa: string;
  /** who receives the money, as the customer knows you */
  name: string;
  /** whole paise, more than 0: 49950 is ₹499.50 */
  amountPaise: number;
  /** a short text for the customer and your bank statement, e.g. "Order 1042" (cut after 50 characters) */
  note?: string | null;
  /** your order number, to find the payment again: letters and digits only (anything else is dropped), at most 35 */
  ref?: string | null;
};

/** upi://pay?pa=myshop@okaxis&pn=My%20Shop&am=499.50&cu=INR&tn=Order%201042&tr=1042. Stops with an error when a value is wrong. */
export function upiLink({ vpa, name, amountPaise, note, ref }: UpiRequest): string {
  if (!validVPA(vpa)) throw new RangeError("not a UPI ID: " + JSON.stringify(vpa));
  assertPaise(amountPaise);
  if (amountPaise <= 0) throw new RangeError("a UPI payment needs an amount above zero");
  const payee = clean(name, 50);
  if (!payee) throw new RangeError("a UPI payment needs the name of the receiver");
  const rest = amountPaise % 100;
  const fields = [
    "pa=" + vpa.trim(), // only letters, digits, . _ - and one @ (checked above): nothing left to encode
    "pn=" + encode(payee),
    "am=" + String((amountPaise - rest) / 100) + "." + String(rest).padStart(2, "0"),
    "cu=INR",
  ];
  const text = clean(note, 50);
  if (text) fields.push("tn=" + encode(text));
  const reference = String(ref ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 35);
  if (reference) fields.push("tr=" + reference);
  return "upi://pay?" + fields.join("&");
}
`;

const QR_TS = String.raw`// A small QR code maker: text -> black and white squares. This site draws its UPI code itself, so it needs no extra package and no
// outside service learns who pays whom. Written by Build_Core, not by the AI.
//
// A standard QR code (ISO/IEC 18004) in byte mode with error correction level M: it still scans when up to about 15 % is dirty or
// covered. The smallest of the 40 sizes that fits is used, and the mask that is easiest to scan.

// Level M, sizes 1 to 40: check bytes per block (28 from size 22 on) and number of blocks.
const CHECK_BYTES = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26];
const BLOCKS = [
  1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];
const checkBytesOf = (version: number): number => CHECK_BYTES[version - 1] ?? 28;

// The eight masks: where a mask is true, the data square is turned around.
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

type Grid = { size: number; dark: boolean[][]; fixed: boolean[][] };

const emptyRows = (size: number): boolean[][] => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

/** The value followed by its check bits (a BCH code), as used for the format and the size information. */
function withCheckBits(value: number, checkBits: number, generator: number): number {
  let rest = value << checkBits;
  for (let bit = 31 - Math.clz32(rest); rest >>> checkBits; bit = 31 - Math.clz32(rest)) rest ^= generator << (bit - checkBits);
  return (value << checkBits) | rest;
}

/** Rows and columns where the small square marks sit. */
function markCentres(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const last = 4 * version + 10;
  const step = version === 32 ? 26 : Math.ceil((last - 6) / (2 * (count - 1))) * 2;
  return [6, ...Array.from({ length: count - 1 }, (_, i) => last - step * (count - 2 - i))];
}

/** Error correction level M and the mask number, written twice next to the corner marks. */
function drawFormat(dark: boolean[][], mask: number): void {
  const size = dark.length;
  const bits = withCheckBits(mask, 10, 0x537) ^ 0x5412; // level M is 00, so the five data bits are just the mask number
  for (let i = 0; i < 15; i++) {
    const on = ((bits >> i) & 1) === 1;
    if (i < 8) {
      dark[i < 6 ? i : i + 1][8] = on;
      dark[8][size - 1 - i] = on;
    } else {
      dark[8][i === 8 ? 7 : 14 - i] = on;
      dark[size - 15 + i][8] = on;
    }
  }
  dark[size - 8][8] = true;
}

/** Everything a code of this size has before any data is in it. */
function emptyCode(version: number): Grid {
  const size = 17 + 4 * version;
  const dark = emptyRows(size);
  const fixed = emptyRows(size);
  const put = (x: number, y: number, on: boolean): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    dark[y][x] = on;
    fixed[y][x] = true;
  };
  for (let i = 0; i < size; i++) {
    put(i, 6, i % 2 === 0); // the two dotted lines
    put(6, i, i % 2 === 0);
  }
  const square = (cx: number, cy: number, reach: number, isDark: (ring: number) => boolean): void => {
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) put(cx + dx, cy + dy, isDark(Math.max(Math.abs(dx), Math.abs(dy))));
    }
  };
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) square(cx, cy, 4, (ring) => ring !== 2 && ring !== 4);
  const centres = markCentres(version);
  const last = centres.length - 1;
  centres.forEach((cx, i) =>
    centres.forEach((cy, j) => {
      const onCorner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!onCorner) square(cx, cy, 2, (ring) => ring !== 1);
    }),
  );
  for (let i = 0; i < 9; i++) {
    if (!fixed[i][8]) put(8, i, false); // kept free for drawFormat
    if (!fixed[8][i]) put(i, 8, false);
    if (i < 8) {
      put(size - 1 - i, 8, false);
      put(8, size - 1 - i, false);
    }
  }
  if (version >= 7) {
    const bits = withCheckBits(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const on = ((bits >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      put(a, b, on);
      put(b, a, on);
    }
  }
  return { size, dark, fixed };
}

// Arithmetic with 256 numbers (GF(256), polynomial 0x11D), needed for the check bytes.
const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x > 255) x ^= 0x11d;
}
const times = (a: number, b: number): number => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** The Reed-Solomon check bytes of one block: with them a scanner repairs squares it could not read. */
function checkBytes(data: number[], count: number): number[] {
  let generator = [1];
  for (let i = 0; i < count; i++) {
    const next = [...generator, 0];
    generator.forEach((g, j) => (next[j + 1] ^= times(g, EXP[i])));
    generator = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    if (lead) generator.forEach((g, j) => (rest[i + j] ^= times(g, lead)));
  }
  return rest.slice(data.length);
}

/** Text bytes -> all bytes of the code: mode, length, text, filling, then the check bytes, shuffled block by block. */
function codeBytes(text: Uint8Array, version: number, total: number): number[] {
  const blocks = BLOCKS[version - 1];
  const check = checkBytesOf(version);
  const room = total - blocks * check;
  const bits: number[] = [];
  const add = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  add(4, 4); // byte mode
  add(text.length, version < 10 ? 8 : 16);
  text.forEach((b) => add(b, 8));
  while (bits.length < room * 8 && bits.length % 8) bits.push(0); // the length and the mode take 12 or 20 bits: four zeros complete them
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((n, b) => n * 2 + b, 0));
  for (let i = 0; data.length < room; i++) data.push(i % 2 === 0 ? 0xec : 0x11);

  const short = Math.floor(total / blocks) - check;
  const longBlocks = total % blocks; // the last blocks hold one byte more
  const parts: { data: number[]; check: number[] }[] = [];
  let at = 0;
  for (let b = 0; b < blocks; b++) {
    const length = short + (b >= blocks - longBlocks ? 1 : 0);
    const part = data.slice(at, at + length);
    parts.push({ data: part, check: checkBytes(part, check) });
    at += length;
  }
  const out: number[] = [];
  for (let i = 0; i <= short; i++) for (const p of parts) if (i < p.data.length) out.push(p.data[i]);
  for (let i = 0; i < check; i++) for (const p of parts) out.push(p.check[i]);
  return out;
}

/** Writes the bytes into the free squares: two columns at a time, from the right, up and down in turn. */
function drawData(grid: Grid, bytes: number[]): void {
  let i = 0;
  let up = true;
  for (let right = grid.size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5; // the dotted line
    for (let step = 0; step < grid.size; step++) {
      const y = up ? grid.size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (grid.fixed[y][x]) continue;
        grid.dark[y][x] = i < bytes.length * 8 && ((bytes[i >> 3] >> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
    up = !up;
  }
}

/** How hard a code is to scan (long lines, big patches, shapes like a corner mark, too dark or too light). Lower is better. */
function penalty(dark: boolean[][]): number {
  const size = dark.length;
  const lines = [...dark, ...dark.map((_, x) => dark.map((row) => row[x]))].map((line) => line.map((on) => (on ? "1" : "0")).join(""));
  let score = 0;
  for (const line of lines) {
    for (const run of line.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
    for (const mark of ["10111010000", "00001011101"]) {
      for (let at = line.indexOf(mark); at >= 0; at = line.indexOf(mark, at + 1)) score += 40;
    }
  }
  let count = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (dark[y][x]) count++;
      if (x && y && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y - 1][x - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((count * 100) / (size * size) - 50) / 5) * 10;
}

/** The QR code of a text: rows of squares, true is black. Stops with an error when the text is empty or longer than 2331 bytes. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  if (!bytes.length) throw new RangeError("a QR code needs a text");
  for (let version = 1; version <= 40; version++) {
    const grid = emptyCode(version);
    const total = Math.floor(grid.fixed.reduce((n, row) => n + row.filter((f) => !f).length, 0) / 8);
    const room = total - BLOCKS[version - 1] * checkBytesOf(version);
    if (bytes.length + (version < 10 ? 2 : 3) > room) continue;
    drawData(grid, codeBytes(bytes, version, total));
    let best: boolean[][] = [];
    let bestScore = Infinity;
    MASKS.forEach((mask, number) => {
      const dark = grid.dark.map((row, y) => row.map((on, x) => (grid.fixed[y][x] ? on : on !== mask(x, y))));
      drawFormat(dark, number);
      const score = penalty(dark);
      if (score < bestScore) {
        best = dark;
        bestScore = score;
      }
    });
    return best;
  }
  throw new RangeError("this text is too long for a QR code");
}

/**
 * The black squares as one SVG path, moved in by the white border every QR code needs (4 squares). Draw it in black on white:
 * viewBox = "0 0 " + n + " " + n with n = matrix size + 8.
 */
export function qrPath(dark: boolean[][], border = 4): string {
  let path = "";
  dark.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let end = x;
      while (row[end + 1]) end++;
      path += "M" + (x + border) + " " + (y + border) + "h" + (end - x + 1) + "v1H" + (x + border) + "z";
      x = end;
    }
  });
  return path;
}
`;

const UPI_QR_TSX = String.raw`"use client";
// "Pay with any UPI app": a QR code to scan with a phone, and on a phone a button that opens the UPI app.
// Written by Build_Core, not by the AI. The code is drawn right here: nothing is sent to another website.
//   <UpiQr vpa={settings["payment.upiId"]} name={settings["site.name"]} amountPaise={order.total} note={"Order " + order.id} reference={order.id} />
//
// This is NOT proof of payment (see lib/upi.ts): the order stays unpaid until the payment gateway or the owner has confirmed the money.
import { useMemo } from "react";
import { formatINR } from "@/lib/india";
import { qrMatrix, qrPath } from "@/lib/qr";
import { UPI_NOT_PROOF, upiLink } from "@/lib/upi";

type Props = {
  /** the UPI ID of the shop, e.g. "myshop@okaxis" (a site setting the owner enters) */
  vpa: string | null | undefined;
  name: string | null | undefined;
  /** whole paise: 49950 is ₹499.50 */
  amountPaise: number;
  note?: string | null;
  /** the order number, to find the payment again */
  reference?: string | null;
  className?: string;
};

export default function UpiQr({ vpa, name, amountPaise, note, reference, className }: Props) {
  const code = useMemo(() => {
    try {
      const id = String(vpa ?? "").trim();
      const link = upiLink({ vpa: id, name: String(name ?? "").trim() || id, amountPaise, note, ref: reference });
      const dark = qrMatrix(link);
      return { id, link, amount: formatINR(amountPaise), size: dark.length + 8, path: qrPath(dark) };
    } catch {
      return null; // the owner has not entered a (correct) UPI ID yet
    }
  }, [vpa, name, amountPaise, note, reference]);

  if (!code) {
    return (
      <p className="text-sm text-muted-foreground" data-upi-qr="off">
        UPI payment is not available right now. Please choose another way to pay.
      </p>
    );
  }
  return (
    <section
      aria-label="Pay with UPI"
      data-upi-qr="on"
      className={className ?? "w-full max-w-xs space-y-3 rounded-theme border border-border bg-surface p-4 text-center text-foreground"}
    >
      <p className="text-lg font-semibold">Pay {code.amount} with any UPI app</p>
      {/* always black on white, also on a dark site: scanners need it */}
      <svg
        role="img"
        aria-label={"QR code for a UPI payment of " + code.amount + " to " + code.id}
        viewBox={"0 0 " + code.size + " " + code.size}
        shapeRendering="crispEdges"
        className="mx-auto block h-auto w-56 max-w-full rounded"
      >
        <rect width={code.size} height={code.size} fill="#ffffff" />
        <path d={code.path} fill="#000000" />
      </svg>
      <p className="break-all text-sm">
        UPI ID: <span className="select-all font-medium">{code.id}</span>
      </p>
      {/* hidden where there is a mouse: a computer has no UPI app to open */}
      <a
        href={code.link}
        className="inline-flex min-h-11 w-full items-center justify-center rounded-theme bg-primary px-5 py-2 text-base font-semibold text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hidden"
      >
        Open UPI app
      </a>
      <p className="text-xs text-muted-foreground">{UPI_NOT_PROOF}</p>
    </section>
  );
}
`;

const INVOICE_TS = String.raw`// GST invoices: works out every amount, gives the invoice its number and writes the page a customer can print or save as PDF.
// Written by Build_Core, not by the AI.
//
// Which document it is (CGST Rules 2017, rules 46, 46A and 49):
//   - seller WITH a GSTIN: "Tax Invoice"; only exempt items (0 %): "Bill of Supply"; taxed and exempt items for a customer without a
//     GSTIN: "Invoice-cum-Bill of Supply".
//   - seller WITHOUT a GSTIN: a plain "Invoice" without GST, because only a registered business may charge it (CGST Act, section 32).
// Which tax (place of supply, IGST Act sections 10 and 12): in the seller's own state CGST + SGST (UTGST in some union territories),
// in another state IGST.
//
// NOT covered, ask your accountant: composition scheme, exports and SEZ, reverse charge, cess, credit notes for returns, and
// e-invoices with an IRN (businesses above the turnover limit). This is a tool, not tax advice.
import { assertPaise, financialYear, findIndianState, formatINR, gstFromInclusive, gstSplit, shareOf, toIST, validGSTIN, type IndianState } from "@/lib/india";

export type InvoiceParty = {
  name: string;
  /** may have several lines */
  address?: string | null;
  /** state or union territory: GST code ("27") or name */
  state?: string | null;
  pincode?: string | null;
  gstin?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type InvoiceItem = {
  name: string;
  /** HSN code (goods) or SAC code (services) */
  hsn?: string | null;
  /** up to three decimals, e.g. 1.5 for 1.5 kg */
  quantity: number;
  /** "pcs", "kg", "hours" ... */
  unit?: string | null;
  /** the price of ONE, in paise */
  unitPrice: number;
  /** taken off this line, in paise */
  discount?: number | null;
  /** GST in percent, e.g. 5 or 18; 0 for exempt items */
  gstRate?: number | null;
};

export type InvoiceInput = {
  /** from issueInvoice or invoiceNumber below */
  number: string;
  date: Date | string | number;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  /** where the goods go, when that is not the buyer's address */
  delivery?: InvoiceParty | null;
  items: InvoiceItem[];
  /** true (default): the prices already contain GST, the way shops show them. false: GST is added on top. */
  pricesIncludeGst?: boolean;
  /** a discount on the whole order in paise (a coupon): shared out over the items */
  discount?: number | null;
  /**
   * Only needed when it is not the state worked out here: for a customer with a GSTIN the state of that GSTIN, for anyone else the
   * delivery state, then the buyer's, then the seller's. Services done at your place (restaurant, salon, clinic, gym, hotel, event)
   * count where they are done: pass the seller's state.
   */
  placeOfSupply?: string | null;
  /** what the customer was charged, in paise: an invoice that comes to any other amount is refused */
  charged?: number | null;
  /** e.g. "Paid online on 20 Dec 2026" */
  payment?: string | null;
  notes?: string | null;
};

export type InvoiceLine = {
  name: string;
  hsn: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  discount: number;
  gstRate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
};

/** A finished invoice. Plain data: issueInvoice saves it when it is issued, and the saved one is shown, so it never changes afterwards. */
export type Invoice = {
  title: "Tax Invoice" | "Bill of Supply" | "Invoice-cum-Bill of Supply" | "Invoice";
  number: string;
  /** ISO date and time; printed as an Indian date */
  date: string;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  delivery: InvoiceParty | null;
  /** null on an invoice without GST */
  placeOfSupply: { code: string; name: string } | null;
  /** which taxes it has: "SGST" = CGST + SGST, "UTGST" = CGST + UTGST */
  tax: "SGST" | "UTGST" | "IGST" | "none";
  pricesIncludeGst: boolean;
  lines: InvoiceLine[];
  taxByRate: { rate: number; taxable: number; cgst: number; sgst: number; igst: number }[];
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  totalInWords: string;
  payment: string;
  notes: string;
  /** for the owner only, never printed: what a tax officer or the customer's accountant may miss */
  warnings: string[];
};

// ---- Amount in words (lakh, crore) ---------------------------------------------------------------------------------------------

const ONES =
  "Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen".split(" ");
const TENS = "- - Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety".split(" ");
const SIZES: [number, string][] = [
  [10000000, "Crore"],
  [100000, "Lakh"],
  [1000, "Thousand"],
  [100, "Hundred"],
];

function inWords(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  const [size, name] = SIZES.find(([s]) => n >= s)!;
  return inWords(Math.floor(n / size)) + " " + name + (n % size ? " " + inWords(n % size) : "");
}

/** 12345650 -> "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Fifty Paise Only" */
export function amountInWords(paise: number): string {
  assertPaise(paise);
  const abs = Math.abs(paise);
  const rest = abs % 100;
  const rupees = (abs - rest) / 100;
  const parts = [rupees || !rest ? "Rupees " + inWords(rupees) : "", rest ? inWords(rest) + " Paise" : ""].filter(Boolean);
  return (paise < 0 ? "Minus " : "") + parts.join(" and ") + " Only";
}

// ---- Invoice numbers -----------------------------------------------------------------------------------------------------------

/** At most 16 letters, digits, "-" and "/" (CGST Rules, rule 46). */
export const validInvoiceNumber = (n: unknown): boolean => typeof n === "string" && /^[A-Za-z0-9/-]{1,16}$/.test(n);

const seriesOf = (prefix: string, date: Date | string | number): string => {
  if (!/^[A-Za-z0-9-]{1,6}$/.test(prefix)) throw new RangeError("the invoice prefix must be 1 to 6 letters or digits: " + JSON.stringify(prefix));
  return prefix + "/" + financialYear(date).slice(2);
};

/** Number 123 of the financial year 2026-27 -> "INV/26-27/000123". The series starts again at 1 on 1 April. */
export function invoiceNumber(o: { sequence: number; date: Date | string | number; prefix?: string }): string {
  const series = seriesOf(o.prefix ?? "INV", o.date);
  const room = 16 - series.length - 1;
  if (!Number.isSafeInteger(o.sequence) || o.sequence < 1) throw new RangeError("the running number must be 1 or more");
  if (String(o.sequence).length > room) throw new RangeError("this invoice number would be longer than 16 characters: use a shorter prefix");
  return series + "/" + String(o.sequence).padStart(Math.min(6, room), "0");
}

// Prisma's codes for "somebody else was writing at the same moment": the row exists by now (P2002), a write conflict or deadlock
// (P2034), on SQLite a locked file (P1008).
const TRY_AGAIN = ["P2002", "P2034", "P1008"];
const TRIES = 6;

// One invoice at a time on this server: fewer conflicts, and SQLite lets only one writer in at a time.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- db is the site's Prisma client (or a test double); only the two tables below are used */

/**
 * Issues the invoice of one order (booking, fee ...) ONCE: the next number is taken and the invoice is saved in one database transaction,
 * so there are no gaps and no two invoices with the same number, and asking again gives the saved invoice. It is saved as JSON text,
 * because not every database has JSON columns.
 *   const invoice = await issueInvoice(db, { reference: "order:" + order.id, userId: order.userId }, (number, date) => buildInvoice({ number, date, ... }));
 * Needs the InvoiceCounter and Invoice models (added to prisma/schema.prisma by Build_Core).
 */
export async function issueInvoice(
  db: any,
  key: { reference: string; userId?: string | null },
  make: (number: string, date: Date) => Invoice,
  options: { prefix?: string; date?: Date } = {},
): Promise<Invoice> {
  const saved = async (): Promise<Invoice | null> => {
    const row = await db.invoice.findUnique({ where: { reference: key.reference } });
    return row ? (JSON.parse(row.data) as Invoice) : null;
  };
  const before = await saved();
  if (before) return before;
  const date = options.date ?? new Date();
  const series = seriesOf(options.prefix ?? "INV", date);
  for (let attempt = 1; ; attempt++) {
    try {
      // made in the meantime (or by a try that only seemed to fail)? Then that one.
      return await oneAtATime(async () => (await saved()) ?? (await db.$transaction(async (tx: any) => {
        const counter = await tx.invoiceCounter.upsert({ where: { series }, create: { series, last: 1 }, update: { last: { increment: 1 } } });
        const number = invoiceNumber({ sequence: counter.last, date, prefix: options.prefix });
        const invoice = make(number, date);
        if (invoice.number !== number) throw new Error("the invoice must use the number it was given");
        await tx.invoice.create({ data: { number, reference: key.reference, userId: key.userId ?? null, data: JSON.stringify(invoice) } });
        return invoice;
      })));
    } catch (e: any) {
      // Two requests for the same order at the same moment: the other one was first (and our number was given back).
      const other = await saved();
      if (other) return other;
      // Two orders at the same moment: some databases let only one of them through and ask the other one to try again.
      if (attempt === TRIES || !TRY_AGAIN.includes(e?.code)) throw e;
      await new Promise((done) => setTimeout(done, attempt * (20 + Math.random() * 80)));
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---- The amounts ---------------------------------------------------------------------------------------------------------------

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function party(p: InvoiceParty, who: string): InvoiceParty {
  const gstin = text(p.gstin).toUpperCase();
  if (!text(p.name)) throw new RangeError("the invoice needs the name of the " + who);
  if (gstin && !validGSTIN(gstin)) throw new RangeError("the GSTIN of the " + who + " is not valid: " + gstin);
  return { name: text(p.name), address: text(p.address), state: text(p.state), pincode: text(p.pincode), gstin, phone: text(p.phone), email: text(p.email) };
}

/** The seller, from the site settings (key -> value) the owner edits in the admin area. */
export function invoiceSeller(settings: Record<string, string | null | undefined>): InvoiceParty {
  const s = (key: string): string => text(settings[key]);
  return {
    name: s("business.legalName") || s("site.name"),
    address: s("business.address") || s("contact.address"),
    state: s("business.state"),
    gstin: s("business.gstin"),
    phone: s("contact.phone"),
    email: s("contact.email"),
  };
}

const stateOf = (p: InvoiceParty | null): IndianState | null => (p ? ((p.gstin && findIndianState(p.gstin.slice(0, 2))) || findIndianState(p.state)) : null);

const sum = (lines: InvoiceLine[], key: "taxable" | "cgst" | "sgst" | "igst" | "total"): number => lines.reduce((n, l) => n + l[key], 0);

/** Works out the whole invoice. Stops with an error when something is wrong or missing: better no invoice than a wrong one. */
export function buildInvoice(input: InvoiceInput): Invoice {
  if (!validInvoiceNumber(input.number)) throw new RangeError("not an invoice number (at most 16 letters, digits, - and /): " + JSON.stringify(input.number));
  const date = new Date(input.date);
  if (!Number.isFinite(date.getTime())) throw new RangeError("the invoice needs a valid date");
  if (!input.items.length) throw new RangeError("an invoice needs at least one item");
  const seller = party(input.seller, "seller");
  const buyer = party(input.buyer, "buyer");
  const delivery = input.delivery ? party({ ...input.delivery, name: text(input.delivery.name) || buyer.name }, "person who gets the goods") : null;
  const warnings: string[] = [];

  // A seller without a GSTIN charges no GST, so states and rates do not matter.
  const registered = !!seller.gstin;
  const home = stateOf(seller);
  if (registered && !home) throw new RangeError("the seller's state is missing");
  const asked = text(input.placeOfSupply);
  if (asked && !findIndianState(asked)) throw new RangeError("the place of supply is not an Indian state or union territory: " + JSON.stringify(asked));
  const place = registered ? (findIndianState(asked) ?? (buyer.gstin ? stateOf(buyer) : (stateOf(delivery) ?? stateOf(buyer))) ?? home) : null;

  const gross = input.items.map((item) => {
    if (!text(item.name)) throw new RangeError("every item needs a name");
    const thousandths = Math.round(item.quantity * 1000);
    if (!(thousandths > 0) || Math.abs(item.quantity * 1000 - thousandths) > 1e-6) throw new RangeError("the quantity must be above 0 with at most three decimals: " + item.name);
    assertPaise(item.unitPrice, "the price of " + item.name);
    const discount = item.discount ?? 0;
    assertPaise(discount, "the discount on " + item.name);
    const price = shareOf(item.unitPrice, thousandths, 1000);
    if (item.unitPrice < 0 || discount < 0 || discount > price) throw new RangeError("the price or the discount is wrong: " + item.name);
    return price - discount;
  });
  const net = gross.reduce((a, b) => a + b, 0);
  const orderDiscount = input.discount ?? 0;
  assertPaise(orderDiscount, "the discount");
  if (orderDiscount < 0 || orderDiscount > net) throw new RangeError("the discount is larger than the order");

  let before = 0;
  const lines = input.items.map((item, i): InvoiceLine => {
    // the order discount, shared out by price; the shares add up to it exactly
    const share = net ? shareOf(orderDiscount, before + gross[i], net) - shareOf(orderDiscount, before, net) : 0;
    before += gross[i];
    const amount = gross[i] - share;
    const gstRate = registered ? (item.gstRate ?? 0) : 0;
    let t = { taxable: amount, cgst: 0, sgst: 0, igst: 0 };
    if (registered && home && place) {
      t = input.pricesIncludeGst === false ? { taxable: amount, ...gstSplit(amount, gstRate, home.code, place.code) } : gstFromInclusive(amount, gstRate, home.code, place.code);
    }
    return {
      name: text(item.name),
      hsn: text(item.hsn),
      quantity: item.quantity,
      unit: text(item.unit),
      unitPrice: item.unitPrice,
      discount: (item.discount ?? 0) + share,
      gstRate,
      ...t,
      total: t.taxable + t.cgst + t.sgst + t.igst,
    };
  });

  const total = sum(lines, "total");
  assertPaise(total, "the total");
  if (input.charged !== null && input.charged !== undefined && input.charged !== total) {
    throw new RangeError("the invoice comes to " + formatINR(total) + ", but the customer was charged " + formatINR(input.charged) + ": is a delivery charge or a discount missing?");
  }

  const taxed = lines.filter((l) => l.gstRate > 0);
  const title = !registered ? "Invoice" : !taxed.length ? "Bill of Supply" : taxed.length < lines.length && !buyer.gstin ? "Invoice-cum-Bill of Supply" : "Tax Invoice";
  const rates = [...new Set(lines.map((l) => l.gstRate))].sort((a, b) => a - b);
  if (registered) {
    const noCode = lines.filter((l) => !l.hsn).map((l) => l.name);
    if (!taxed.length) warnings.push("No item has a GST rate: that is only right for exempt goods and services.");
    if (noCode.length) warnings.push("HSN/SAC code missing: " + noCode.join(", "));
    if (!seller.address) warnings.push("The seller's address is missing.");
    if (!buyer.gstin && sum(lines, "taxable") >= 5000000 && !(buyer.address && stateOf(buyer))) warnings.push("From ₹50,000 on, the customer's address and state must be on the invoice.");
    if (seller.gstin && seller.state && findIndianState(seller.state)?.code !== home?.code) warnings.push("The seller's state does not match the GSTIN; the GSTIN was used.");
    if (buyer.gstin && buyer.state && findIndianState(buyer.state)?.code !== stateOf(buyer)?.code) warnings.push("The customer's state does not match the GSTIN; the GSTIN was used.");
  }
  return {
    title,
    number: input.number,
    date: date.toISOString(),
    seller,
    buyer,
    delivery,
    placeOfSupply: place ? { code: place.code, name: place.name } : null,
    tax: !taxed.length || !home || !place ? "none" : home.code === place.code ? home.localTax : "IGST",
    pricesIncludeGst: input.pricesIncludeGst !== false,
    lines,
    taxByRate: rates.map((rate) => {
      const same = lines.filter((l) => l.gstRate === rate);
      return { rate, taxable: sum(same, "taxable"), cgst: sum(same, "cgst"), sgst: sum(same, "sgst"), igst: sum(same, "igst") };
    }),
    taxable: sum(lines, "taxable"),
    cgst: sum(lines, "cgst"),
    sgst: sum(lines, "sgst"),
    igst: sum(lines, "igst"),
    total,
    totalInWords: amountInWords(total),
    payment: text(input.payment),
    notes: text(input.notes),
    warnings,
  };
}

// ---- The page ------------------------------------------------------------------------------------------------------------------

/** Headers for the route that returns the page: new Response(renderInvoiceHtml(invoice), { headers: INVOICE_HEADERS }) */
export const INVOICE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex" };

// Every value goes through here, so a product called <script> is printed as text and never runs.
const esc = (v: unknown): string =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const percent = (n: number): string => String(Number(n.toFixed(3))) + "%";

const CSS =
  "*{box-sizing:border-box}body{margin:0;background:#f3f4f6;color:#111;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,Noto Sans,sans-serif}" +
  ".bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;max-width:210mm;margin:16px auto 0;padding:0 16px}" +
  ".bar button{min-height:44px;padding:0 18px;border:0;border-radius:8px;background:#111;color:#fff;font:inherit;font-weight:600;cursor:pointer}" +
  ".hint>div{width:100%;border:1px solid #b45309;border-radius:8px;background:#fffbeb;padding:10px 14px}.hint ul{margin:4px 0;padding-left:20px}" +
  "main{max-width:210mm;margin:16px auto;padding:12mm;background:#fff}h1{margin:0;font-size:22px}h2{margin:0 0 4px;font-size:12px;text-transform:uppercase;color:#555}" +
  "p{margin:0}.row{display:flex;flex-wrap:wrap;gap:16px;justify-content:space-between;margin-bottom:16px}.row>div{flex:1 1 220px}.end{text-align:right}" +
  ".wide{overflow-x:auto}table{width:100%;border-collapse:collapse;margin-bottom:12px}th,td{border:1px solid #ccc;padding:6px;vertical-align:top;text-align:left}" +
  "th{background:#f3f4f6;font-size:12px}td.n,th.n{text-align:right;white-space:nowrap}.total td{font-weight:700}small{color:#555}.sign{margin-top:32px;text-align:right}.sign p+p{margin-top:48px}" +
  "@page{size:A4;margin:12mm}@media print{body{background:#fff}.bar{display:none}main{margin:0;padding:0;max-width:none}.wide{overflow:visible}tr{break-inside:avoid}th{-webkit-print-color-adjust:exact;print-color-adjust:exact}}";

function partyHtml(p: InvoiceParty, withState: boolean): string {
  const state = stateOf(p);
  const rows = [
    "<strong>" + esc(p.name) + "</strong>",
    esc(p.address).replace(/\r?\n/g, "<br>"),
    esc([state ? state.name : p.state, p.pincode].filter(Boolean).join(" - ")) + (withState && state ? " (state code " + state.code + ")" : ""),
    p.gstin ? "GSTIN: " + esc(p.gstin) : "",
    p.phone ? "Phone: " + esc(p.phone) : "",
    p.email ? "Email: " + esc(p.email) : "",
  ];
  return "<p>" + rows.filter(Boolean).join("<br>") + "</p>";
}

/**
 * The invoice as a complete web page with a "Print / Save as PDF" button. Every value is escaped. { owner: true } (for an admin) also
 * shows the hints about missing details above it, on the screen only.
 */
export function renderInvoiceHtml(invoice: Invoice, options: { owner?: boolean } = {}): string {
  const v = invoice;
  const gst = v.seller.gstin !== "";
  const inState = v.tax === "SGST" || v.tax === "UTGST";
  const cell = (content: string, tag = "td"): string => "<" + tag + ' class="n">' + content + "</" + tag + ">";
  const money = (paise: number): string => cell(esc(formatINR(paise)));
  const taxHead = v.tax === "none" ? "" : cell("GST", "th") + (inState ? cell("CGST", "th") + cell(v.tax, "th") : cell("IGST", "th"));
  const taxCells = (l: { cgst: number; sgst: number; igst: number }, rate: string): string =>
    v.tax === "none" ? "" : cell(rate) + (inState ? money(l.cgst) + money(l.sgst) : money(l.igst));
  const anyDiscount = v.lines.some((l) => l.discount > 0);

  const items = v.lines.map(
    (l, i) =>
      "<tr>" + cell(String(i + 1)) + "<td>" + esc(l.name) + (l.hsn ? "<br><small>HSN/SAC: " + esc(l.hsn) + "</small>" : "") + "</td>" +
      cell(esc(l.quantity) + (l.unit ? " " + esc(l.unit) : "")) + money(l.unitPrice) + (anyDiscount ? money(l.discount) : "") +
      (v.tax === "none" ? "" : money(l.taxable)) + taxCells(l, percent(l.gstRate)) + money(l.total) + "</tr>",
  );
  const totalRow =
    '<tr class="total"><td></td><td>Total</td><td></td><td></td>' + (anyDiscount ? "<td></td>" : "") + (v.tax === "none" ? "" : money(v.taxable)) + taxCells(v, "") + money(v.total) + "</tr>";
  const rates = v.taxByRate.filter((r) => r.rate > 0 || v.taxByRate.length > 1);
  const summary =
    v.tax === "none" || rates.length < 2
      ? ""
      : '<div class="wide"><table><thead><tr><th>GST rate</th>' + cell("Taxable value", "th") + (inState ? cell("CGST", "th") + cell(v.tax, "th") : cell("IGST", "th")) + "</tr></thead><tbody>" +
        rates.map((r) => "<tr><td>" + (inState ? percent(r.rate) + " (" + percent(r.rate / 2) + " + " + percent(r.rate / 2) + ")" : percent(r.rate)) + "</td>" + money(r.taxable) + (inState ? money(r.cgst) + money(r.sgst) : money(r.igst)) + "</tr>").join("") +
        "</tbody></table></div>";
  const oneRate = v.tax !== "none" && rates.length === 1 && inState ? "<p><small>GST " + percent(rates[0].rate) + " = CGST " + percent(rates[0].rate / 2) + " + " + v.tax + " " + percent(rates[0].rate / 2) + "</small></p>" : "";

  const hints =
    options.owner && v.warnings.length
      ? '<div class="bar hint"><div><strong>Only you see this:</strong><ul>' + v.warnings.map((w) => "<li>" + esc(w) + "</li>").join("") + "</ul>Correct it in the admin area for the next invoices; an invoice that was issued stays as it is.</div></div>"
      : "";

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>' +
    esc(v.title + " " + v.number) + "</title><style>" + CSS + "</style></head><body>" +
    '<div class="bar"><button type="button" onclick="window.print()">Print / Save as PDF</button><small>For a PDF, choose "Save as PDF" as the printer.</small></div>' + hints + "<main>" +
    '<div class="row"><div><h1>' + esc(v.title) + "</h1>" + (gst ? "<small>ORIGINAL FOR RECIPIENT</small>" : "") + '</div><div class="end"><p>No. <strong>' + esc(v.number) + "</strong><br>Date: " + esc(toIST(v.date, "date")) + "</p></div></div>" +
    '<div class="row"><div><h2>Sold by</h2>' + partyHtml(v.seller, gst) + "</div><div><h2>Billed to</h2>" + partyHtml(v.buyer, gst) + "</div>" + (v.delivery ? "<div><h2>Delivered to</h2>" + partyHtml(v.delivery, gst) + "</div>" : "") + "</div>" +
    (v.placeOfSupply ? '<div class="row"><p>Place of supply: ' + esc(v.placeOfSupply.name) + " (" + esc(v.placeOfSupply.code) + ")" + (v.tax === "none" ? "" : "<br>Tax payable on reverse charge: No") + "</p></div>" : "") +
    '<div class="wide"><table><thead><tr>' + cell("#", "th") + "<th>Item</th>" + cell("Quantity", "th") + cell(v.tax === "none" ? "Price" : v.pricesIncludeGst ? "Price (incl. GST)" : "Price (excl. GST)", "th") + (anyDiscount ? cell("Discount", "th") : "") +
    (v.tax === "none" ? "" : cell("Taxable value", "th")) + taxHead + cell("Amount", "th") + "</tr></thead><tbody>" + items.join("") + totalRow + "</tbody></table></div>" + oneRate + summary +
    "<p><strong>Amount in words:</strong> " + esc(v.totalInWords) + "</p>" + (v.payment ? "<p>" + esc(v.payment) + "</p>" : "") + (v.notes ? "<p>" + esc(v.notes).replace(/\r?\n/g, "<br>") + "</p>" : "") +
    '<div class="sign"><p>For ' + esc(v.seller.name) + "</p><p>Authorised signatory</p></div></main></body></html>"
  );
}
`;

const DPDP_TS = String.raw`// Privacy notice and consent texts for India's Digital Personal Data Protection Act, 2023 (DPDP Act) and the DPDP Rules, 2025.
// Written by Build_Core, not by the AI.
//
// THIS IS A STARTING TEMPLATE, NOT LEGAL ADVICE. It says the points the law asks for in plain words, but only you know what your
// business really does with personal data: fill in every field truthfully, take out what is not true, and have a lawyer read it.
//
//   const info = dpdpInfo(settings, { purposes, sharedWith, updated: "2026-12-20" });   the contact data comes from the site settings
//   const notice = dpdpNotice(info);
//   notice.sections.map((s) => ...heading, text, list)          the public page /privacy, as normal React text
//   dpdpConsent(info, purpose)                                  the text next to a checkbox that is NOT ticked beforehand
//   dpdpMissing(settings)                                       what the owner still has to enter: show it in the admin area only
import { toIST } from "@/lib/india";

/** For the site owner (admin area), not for visitors. */
export const DPDP_OWNER_NOTE =
  "This privacy notice is a starting template, not legal advice. Check that every sentence is true for your business, enter a real contact person, and have a lawyer read it before you rely on it.";

export type DpdpContact = { name: string; email: string; phone?: string | null; address?: string | null };

export type DpdpPurpose = {
  /** why you need the data, to follow "to": "deliver your orders and keep you informed about them" */
  purpose: string;
  /** which data, item by item: ["name", "delivery address", "mobile number"] */
  data: string[];
  /** how long it is kept: "as long as the tax law asks for invoices to be kept" */
  keep?: string | null;
  /** true when the customer can say no and still use the site (newsletter, offers) */
  optional?: boolean;
};

export type DpdpInfo = {
  siteName: string;
  /** the business that decides why and how the data is used (in the Act: the Data Fiduciary) */
  business: DpdpContact;
  /** who answers questions and complaints about personal data */
  grievanceOfficer: DpdpContact;
  purposes: DpdpPurpose[];
  /** everyone who gets data from you, and why: { who: "Razorpay", why: "to take payments" } */
  sharedWith?: { who: string; why: string }[];
  /** the page where a signed-in customer withdraws consent and asks for a copy, a correction or deletion: as easy as giving consent */
  withdrawUrl: string;
  /** the date of this text */
  updated: Date | string | number;
  /** other languages the notice is offered in: ["Hindi", "Tamil"] */
  languages?: string[];
  /** days until a complaint is answered: at most 90 (DPDP Rules, rule 14) */
  answerWithinDays?: number;
  /**
   * "adults" (default): the site is for people of 18 and older. "with-parent" (schools, classes for children): only when you really
   * check that a parent or guardian has agreed, and neither track children nor show them targeted advertising (section 9 of the Act).
   */
  children?: "adults" | "with-parent";
};

export type DpdpSection = { heading: string; text: string[]; list?: string[] };
export type DpdpNotice = { title: string; updated: string; sections: DpdpSection[]; missing: string[] };

const text = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const and = (items: string[]): string => (items.length < 2 ? items.join("") : items.slice(0, -1).join(", ") + " and " + items[items.length - 1]);
const contact = (c: DpdpContact | undefined): string => [text(c?.name), text(c?.address), text(c?.email), text(c?.phone)].filter(Boolean).join(", ");
const itemsOf = (p: DpdpPurpose): string[] => p.data.map(text).filter(Boolean);

/** The site settings (key -> value) the owner edits in the admin area. */
export type DpdpSettings = Record<string, string | null | undefined>;

/** The information for dpdpNotice and dpdpConsent, with the contact data from the site settings, so that every page says the same. */
export function dpdpInfo(settings: DpdpSettings, own: Pick<DpdpInfo, "purposes" | "updated"> & Partial<DpdpInfo>): DpdpInfo {
  const s = (key: string): string => text(settings[key]);
  return {
    siteName: s("site.name"),
    business: { name: s("business.legalName"), address: s("business.address") || s("contact.address"), email: s("contact.email"), phone: s("contact.phone") },
    grievanceOfficer: { name: s("privacy.officerName"), email: s("privacy.officerEmail") },
    withdrawUrl: "/account/privacy",
    ...own,
  };
}

/** What the owner still has to enter for the privacy notice. For the admin area, not for visitors. */
export function dpdpMissing(settings: DpdpSettings): string[] {
  return missingContacts(dpdpInfo(settings, { purposes: [], updated: 0 }));
}

function missingContacts({ business, grievanceOfficer }: DpdpInfo): string[] {
  const needed: [string | null | undefined, string][] = [
    [business.name, "name of the business"],
    [business.address, "address of the business"],
    [business.email, "e-mail address of the business"],
    [grievanceOfficer.name, "name of the grievance officer"],
    [grievanceOfficer.email, "e-mail address of the grievance officer"],
  ];
  return needed.filter(([value]) => !text(value)).map(([, what]) => what);
}

/** The notice in sections of plain text. A visitor never sees an empty field: what is missing is left out and listed for the owner. */
export function dpdpNotice(info: DpdpInfo): DpdpNotice {
  const site = text(info.siteName) || "this website";
  const business = text(info.business.name) || site;
  const officer = text(info.grievanceOfficer.email) || text(info.grievanceOfficer.phone) ? info.grievanceOfficer : info.business;
  const purposes = info.purposes.filter((p) => text(p.purpose) && itemsOf(p).length);
  const shared = (info.sharedWith ?? []).filter((s) => text(s.who) && text(s.why));
  const languages = (info.languages ?? []).map(text).filter(Boolean);
  const days = Math.min(90, Math.max(1, Math.round(info.answerWithinDays ?? 30)));
  const withdraw = text(info.withdrawUrl);

  const missing = missingContacts(info);
  if (!purposes.length) missing.push("at least one purpose with the data it needs");
  if (!withdraw) missing.push("the page where consent is withdrawn");
  if (!shared.length) missing.push("who else gets data, and why (payment, delivery, hosting and e-mail companies)");

  const sections: DpdpSection[] = [
    {
      heading: "Who is responsible",
      text: [
        business + " runs " + site + " and decides why and how your personal data is used. Under the Digital Personal Data Protection Act, 2023 we are the Data Fiduciary and you are the Data Principal.",
        contact(info.business) ? "Contact: " + contact(info.business) : "",
      ],
    },
    {
      heading: "What we collect and why",
      text: ["We use only the data that is needed for these purposes, and we ask you before we use it for anything else."],
      list: purposes.map((p) => "To " + text(p.purpose) + ": " + and(itemsOf(p)) + "." + (text(p.keep) ? " Kept: " + text(p.keep) + "." : "") + (p.optional ? " This is optional: you can say no and still use the site." : "")),
    },
    {
      heading: "Who else gets your data",
      text: [shared.length ? "We share only what is needed with:" : "We share your data only when that is needed for the purposes above or when a law requires it."],
      list: shared.map((s) => text(s.who) + ": " + text(s.why) + "."),
    },
    {
      heading: "How long we keep it",
      text: ["We delete your data when you withdraw your consent or when the purpose is fulfilled, whichever comes first, unless a law requires us to keep it (for example tax records)."],
    },
    {
      heading: "Your consent and how to withdraw it",
      text: [
        "You can withdraw your consent at any time, as easily as you gave it" + (withdraw ? ": " + withdraw : "") + ".",
        "What we did with your data before that remains lawful. After you withdraw, we stop using the data and may no longer be able to offer services that need it.",
      ],
    },
    {
      heading: "Your rights",
      text: ["You can ask us" + (withdraw ? " on the same page or" : "") + " through the contact below:"],
      list: [
        "for a summary of your data, what we do with it and who received it",
        "to correct, complete or update it",
        "to delete it, unless a law requires us to keep it",
        "to note a person who may use these rights for you if you die or are no longer able to",
      ],
    },
    {
      heading: "Questions and complaints",
      text: [
        contact(officer) ? "Grievance officer: " + contact(officer) + "." : "",
        "We answer within " + days + (days === 1 ? " day" : " days") + ". If you are not satisfied with our answer, you can complain to the Data Protection Board of India.",
      ],
    },
    {
      heading: "Security",
      text: ["We protect your data with reasonable security measures. If a breach affects your data, we inform you and the Data Protection Board."],
    },
    {
      heading: "Children",
      text: [
        info.children === "with-parent"
          ? "We use the data of people under 18 only after a parent or guardian has agreed and we have checked it. We do not track children or show them targeted advertising."
          : "This site is meant for people who are 18 or older. If you are younger, please ask a parent or guardian to use it for you. If a child has given us data, tell us and we delete it.",
      ],
    },
  ];
  if (languages.length) sections.push({ heading: "Languages", text: ["You can read this notice in English, " + and(languages) + "."] });
  return {
    title: "Privacy notice of " + site,
    updated: toIST(info.updated, "date"),
    sections: sections.map((s) => ({ ...s, text: s.text.filter(Boolean) })).filter((s) => s.text.length || s.list?.length),
    missing,
  };
}

export type DpdpConsent = {
  /** next to a checkbox that is NOT ticked beforehand; one checkbox per purpose */
  label: string;
  /** below it, in small text */
  details: string;
  /** save this with the user id and the time: it shows what the customer agreed to, also after the text has changed */
  record: string;
  /** the same as record (what POST /api/consents saves as its text) */
  text: string;
};

/**
 * The request for consent to ONE purpose: which data, what for, how to withdraw and whom to ask. The purpose is one of info.purposes,
 * or its words ("deliver your orders"): then the purpose with those words is used.
 */
export function dpdpConsent(info: DpdpInfo, which: DpdpPurpose | string): DpdpConsent {
  const wanted = typeof which === "string" ? which.trim().toLowerCase() : "";
  const purpose: DpdpPurpose =
    typeof which !== "string"
      ? which
      : info.purposes.find((p) => text(p.purpose).toLowerCase() === wanted) ?? { purpose: which, data: ["the details I give"] };
  const site = text(info.siteName) || "this website";
  const business = text(info.business.name) || site;
  const items = itemsOf(purpose);
  if (!text(purpose.purpose) || !items.length) throw new RangeError("a consent text needs a purpose and the data it is about");
  const label = "I agree that " + business + " uses my " + and(items) + " to " + text(purpose.purpose) + ".";
  const ask = text(info.grievanceOfficer.email) || text(info.business.email);
  const details =
    (purpose.optional ? "This is optional. " : "") +
    "You can withdraw this at any time, as easily as you give it" + (text(info.withdrawUrl) ? ": " + text(info.withdrawUrl) : "") + "." +
    (ask ? " Questions: " + ask + "." : "") +
    " More in the privacy notice.";
  const record = label + " " + details + " (privacy notice of " + toIST(info.updated, "date") + ")";
  return { label, details, record, text: record };
}
`;

const SOURCES: Record<string, string> = {
  "lib/india.ts": INDIA_TS,
  "lib/upi.ts": UPI_TS,
  "lib/qr.ts": QR_TS,
  "components/UpiQr.tsx": UPI_QR_TSX,
  "lib/invoice.ts": INVOICE_TS,
  "app/privacy/dpdp.ts": DPDP_TS,
};
// The Live Preview only sees the frontend part, so everything a page imports is there. lib/india.ts is needed on both sides.
const PARTS = {
  frontend: ["lib/india.ts", "lib/upi.ts", "lib/qr.ts", "components/UpiQr.tsx", "app/privacy/dpdp.ts"],
  backend: ["lib/india.ts", "lib/upi.ts", "lib/invoice.ts"],
};

/**
 * True when a saved project already has the pack: a change of it gets INDIA_RULES and the files again. A website made before the pack
 * existed keeps its own ways (it may keep rupees, not paise), even when the idea is for India.
 */
export function hasIndiaPack(...blobs: (string | null | undefined)[]): boolean {
  return blobs.some((blob) => !!blob?.trim() && parseFiles(blob, "app/page.tsx").some((f) => f.path === "lib/india.ts" && f.content.includes("Written by Build_Core, not by the AI")));
}

/** The files the pack writes into a project: all of them, or those of one part. */
export function indiaFiles(part?: "frontend" | "backend"): GenFile[] {
  return (part ? PARTS[part] : Object.keys(SOURCES)).map((path) => ({ path, content: SOURCES[path].trim() }));
}

/** Writes the pack's files into the frontend or the backend of a project; they replace a file of the same name. Running it twice changes nothing. */
export function applyIndiaFiles(blob: string, part: "frontend" | "backend"): string {
  const files = blob.trim() ? parseFiles(blob, part === "frontend" ? "app/page.tsx" : "app/api/route.ts") : [];
  const pack = indiaFiles(part);
  const own = new Map(pack.map((f) => [f.path, f]));
  const kept = files.map((f) => own.get(f.path) ?? f);
  return serializeFiles([...kept, ...pack.filter((f) => !files.some((x) => x.path === f.path))]);
}

/**
 * Adds the invoice models to the Prisma schema, in place of models of the same name the AI may have written (and of the fields in other
 * models that point to them, which Prisma would refuse). They go before the part lib/blocks adds at the end, because that part is
 * replaced on every change. Running it twice changes nothing.
 */
export function applyIndiaSchema(schema: string): string {
  if (!schema.trim()) return schema;
  const own = schema
    .replace(/\r\n/g, "\n")
    .replace(/^model\s+(?:Invoice|InvoiceCounter)\s*\{[\s\S]*?^\}[ \t]*\n?/gm, "")
    .replace(/^[ \t]+\w+[ \t]+(?:Invoice|InvoiceCounter)(?:\[\]|\?)?(?:[ \t].*)?\n/gm, "");
  const blocks = own.search(/^\/\/ -+ Added by Build_Core integration blocks/m);
  const [before, after] = blocks < 0 ? [own, ""] : [own.slice(0, blocks), own.slice(blocks)];
  return [before.trimEnd(), INDIA_MODELS, after.trim()].filter(Boolean).join("\n\n").replace(/\n{3,}/g, "\n\n") + "\n";
}
