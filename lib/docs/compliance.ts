// docs/COMPLIANCE.md (Phase 4c): the legal checklist of the website's kind of business, each item checked by code against the
// generated files. "Done" means the code has it (the file is named), "Missing" means it does not, "Check yourself" is what code
// cannot see (a process, a promise, a fact about the business). It is a checklist, never a certificate, and it says so.
//
// Sources (as of December 2026): India's Digital Personal Data Protection Act 2023 and DPDP Rules 2025 (notified November 2025;
// most duties apply 18 months later, from May 2027), the Telemedicine Practice Guidelines 2020, the Consumer Protection
// (E-Commerce) Rules 2020, and FSSAI's display rules for food businesses. Pure (no database, no network).
import type { VerificationRecord } from "@/lib/build/job-runner";
import type { GenFile } from "@/lib/files";
import type { Inventory } from "@/lib/docs/inventory";
import { pickIndustry } from "@/lib/industries";
import { table } from "@/lib/docs/md";

export type ComplianceStatus = "done" | "missing" | "check";
export type ComplianceItem = { id: string; title: string; source: string; status: ComplianceStatus; note: string };
export type ComplianceArea = { id: string; title: string; items: ComplianceItem[] };

const LABEL: Record<ComplianceStatus, string> = { done: "✅ Done", missing: "❌ Missing", check: "👀 Check yourself" };

const DPDP = "DPDP Act 2023, DPDP Rules 2025";
const TELEMED = "Telemedicine Practice Guidelines 2020";
const ECOM = "Consumer Protection (E-Commerce) Rules 2020, rule 4";
const FSSAI = "FSS (Labelling and Display) Regulations 2020, FSSAI orders";

const MEDICAL = /\b(doctors?|patients?|clinics?|hospitals?|medical|telemedicine|telehealth|pharmacy|prescriptions?|dentists?|physician)\b/i;
const CHILDREN = /\b(kids?|children|child|students?|schools?|tuition|coaching|minors?|teen\w*)\b/i;
const FOOD = /\b(restaurants?|caf[eé]s?|coffee|bakery|bakeries|cakes?|sweets?|mithai|food|tiffin|cater\w*|kitchens?|dhaba|snacks?|juice|tea stall|grocery|kirana|meals?)\b/i;
const TRACKING = /\b(gps|fleet|vehicles?|live location|real[- ]time location|geofenc\w*|telematics|courier|delivery (?:tracking|drivers?|boys?)|(?:school )?bus tracking|child tracker|pet tracker|live map)\b/i;
/** Analytics, advertising and tracking scripts (none may run on a site for children). */
const TRACKERS = /googletagmanager\.com|google-analytics\.com|\bgtag\(|\bfbq\(|connect\.facebook\.net|adsbygoogle|doubleclick\.net|hotjar|clarity\.ms|mixpanel|segment\.(?:io|com)/i;

type Ctx = { idea: string; files: GenFile[]; inv: Inventory; verification: VerificationRecord | null };

function helpers(c: Ctx) {
  const isCode = (f: GenFile) => /\.(tsx?|jsx?|mjs)$/.test(f.path) && !f.path.startsWith("docs/");
  const code = c.files.filter(isCode);
  const schema = c.files.find((f) => f.path === "prisma/schema.prisma")?.content ?? "";
  const pageOf = (route: string) => c.inv.pages.find((p) => p.route === route);
  const pageText = (route: string) => {
    const p = pageOf(route);
    return p ? (c.files.find((f) => f.path === p.file)?.content ?? "") : "";
  };
  /** The first file whose code matches (optionally only files whose path matches too). */
  const find = (re: RegExp, path?: RegExp) => code.find((f) => (!path || path.test(f.path)) && re.test(f.content))?.path ?? null;
  const field = (re: RegExp) => c.inv.models.some((m) => m.fields.some((x) => re.test(x.name)));
  const model = (re: RegExp) => c.inv.models.find((m) => re.test(m.name)) ?? null;
  const routes = c.inv.pages.map((p) => p.route);
  return { code, schema, pageOf, pageText, find, field, model, routes };
}

const item = (id: string, title: string, source: string, status: ComplianceStatus, note: string): ComplianceItem => ({ id, title, source, status, note });
/** done with the file as evidence, else missing with what to do */
const found = (id: string, title: string, source: string, where: string | null | false, todo: string): ComplianceItem =>
  where ? item(id, title, source, "done", where) : item(id, title, source, "missing", todo);

export function complianceAreas(c: Ctx): ComplianceArea[] {
  const h = helpers(c);
  const industry = pickIndustry(c.idea)?.id ?? null;
  const areas: ComplianceArea[] = [];
  const accounts = h.routes.some((r) => /^\/(register|signup|sign-up)$/.test(r)) || !!h.model(/^User$/);

  // ------------------------------------------------------------------------------------------------ personal data (every site)
  const register = h.pageText("/register") || h.pageText("/signup") || h.pageText("/sign-up");
  const privacy = h.pageOf("/privacy");
  const deleteRoute = c.inv.apis.find((a) => (a.method === "DELETE" && /^\/api\/(me|account|profile|users\/me)(\/|$)/.test(a.route)) || /\/(export|delete-account|my-data|data-export)(\/|$)/.test(a.route));
  const v = c.verification;
  const securityState: ComplianceStatus = !v || v.status === "skipped" ? "check" : v.status === "passed" && c.inv.middleware.headers.length ? "done" : "missing";
  const general: ComplianceItem[] = [
    found("DP-1", "A privacy notice: what data is collected, why, and how to withdraw consent or complain", DPDP + " (section 5, rule 3)", privacy?.file ?? null, "Add a /privacy page and link it in the footer and on every form."),
  ];
  if (accounts) {
    general.push(
      found("DP-2", "Clear consent at sign-up (an unticked checkbox that links the privacy notice)", DPDP + " (section 6)", register && /type=["']checkbox["']/.test(register) && /privacy|consent|agree/i.test(register) ? h.pageOf("/register")?.file ?? h.pageOf("/signup")?.file ?? "sign-up page" : null, "Add a required, unticked consent checkbox with a link to /privacy on the sign-up form."),
      found("DP-3", "People can get their data and have it erased (delete my account / download my data)", DPDP + " (sections 11 and 12)", deleteRoute ? `${deleteRoute.method} ${deleteRoute.route} (${deleteRoute.file})` : null, "Add \"Download my data\" and \"Delete my account\" to the profile or settings page, with their API routes."),
    );
  }
  general.push(
    h.find(/grievance officer|data protection officer|privacy (?:questions|requests|officer)|privacy@/i)
      ? item("DP-4", "A named contact for privacy questions and complaints", DPDP + " (rule 9)", "done", h.find(/grievance officer|data protection officer|privacy (?:questions|requests|officer)|privacy@/i)!)
      : item("DP-4", "A named contact for privacy questions and complaints", DPDP + " (rule 9)", "check", "Put the name, e-mail and phone of the person who answers privacy questions on /privacy."),
    item("DP-5", "Reasonable security safeguards", DPDP + " (section 8(5), rule 6)", securityState, securityState === "done" ? "The security check passed (SECURITY_REPORT.md) and the site sends security headers (middleware.ts)." : securityState === "missing" ? "The security check did not pass: see SECURITY_REPORT.md." : "This build was not verified: run the check (TEST_REPORT.md)."),
    item("DP-6", "A plan for data breaches: tell the people affected and the Data Protection Board (a detailed report within 72 hours)", DPDP + " (rule 7)", "check", "Write down who does what when data leaks; code cannot do this for you."),
    item("DP-7", "Delete personal data once it is no longer needed", DPDP + " (section 8(7), rule 8)", "check", "Decide how long you keep accounts, orders and enquiries, and write it in /privacy."),
  );
  areas.push({ id: "data", title: "Personal data (India DPDP Act 2023 and DPDP Rules 2025; most duties apply from May 2027)", items: general });

  // ------------------------------------------------------------------------------------------------ children (schools, kids)
  if (industry === "school" || CHILDREN.test(c.idea)) {
    const tracker = h.find(TRACKERS);
    const ageCheck = h.find(/dateOfBirth|birthDate|\bdob\b/i, /^app\/api\//);
    areas.push({
      id: "children",
      title: "Children's data (students under 18)",
      items: [
        found("CH-1", "The date of birth is recorded, so the site knows who is under 18", DPDP + " (section 9)", h.field(/^(dateOfBirth|birthDate|dob)$/i) && "prisma/schema.prisma", "Add dateOfBirth to the student's record and ask for it on the form."),
        found("CH-2", "Verifiable consent of a parent or guardian before using a child's data", DPDP + " (section 9(1), rule 10)", h.field(/^(guardianConsentAt|parentConsentAt|guardianConsent|parentalConsent\w*)$/i) && "prisma/schema.prisma", "Add the guardian's details and a guardian consent (guardianConsentAt) for students under 18."),
        found("CH-3", "The server itself refuses an under-18 application without the guardian's consent", DPDP + " (section 9(1))", ageCheck, "Check the age from dateOfBirth in the API route and answer 400 without the guardian's consent."),
        tracker
          ? item("CH-4", "No tracking, behavioural monitoring or targeted advertising aimed at children", DPDP + " (section 9(3))", "missing", `An analytics or advertising script was found in ${tracker}: remove it.`)
          : item("CH-4", "No tracking, behavioural monitoring or targeted advertising aimed at children", DPDP + " (section 9(3))", "done", "No analytics, advertising or tracking script in the code."),
        item("CH-5", "How the guardian is verified (identity, age) is suitable for your school", DPDP + " (rule 10)", "check", "A ticked box records consent; whether you must also verify the guardian's identity depends on your case (educational institutions have exemptions in the Rules). Ask a lawyer."),
      ],
    });
  }

  // ------------------------------------------------------------------------------------------------ healthcare
  if (industry === "clinic" || MEDICAL.test(c.idea)) {
    const REG = /licenseNumber|registrationNumber|regNo|Reg\.? ?No/i;
    const doctorPage = h.pageText("/doctors/[id]") || h.pageText("/doctor/[id]");
    const prescriptionPage = h.code.find((f) => /^app\/.*prescription/i.test(f.path) && f.path.endsWith("page.tsx"));
    const audit = h.model(/^(AuditLog|ActivityLog)$/);
    const attacks = [...(v?.evidence?.probes ?? []), ...(v?.journeys?.checks ?? [])].filter((x) => x.group === "journey");
    const attackState: ComplianceStatus = !attacks.length ? "check" : attacks.some((x) => x.status === "fail") ? "missing" : "done";
    areas.push({
      id: "health",
      title: "Healthcare (India Telemedicine Practice Guidelines 2020 and DPDP)",
      items: [
        found("HC-1", "Each doctor's registration number (State Medical Council / NMC) is shown on the website", TELEMED, doctorPage && REG.test(doctorPage) ? h.pageOf("/doctors/[id]")?.file ?? "doctor page" : null, "Show \"Reg. No.\" with the registration number and the qualification on the doctor's page."),
        prescriptionPage
          ? found("HC-2", "Prescriptions show the doctor's name, qualification and registration number", TELEMED, REG.test(prescriptionPage.content) && prescriptionPage.path, "Print the doctor's registration number and qualification on the prescription page.")
          : item("HC-2", "Prescriptions show the doctor's name, qualification and registration number", TELEMED, "check", "This site has no prescription page; if doctors prescribe, their registration number must be on it."),
        found("HC-3", "A notice that the site gives no medical advice, with what to do in an emergency", TELEMED, h.find(/emergency/i, /^(app|components)\//) && h.find(/medical advice/i, /^(app|components)\//), "Add \"This website does not give medical advice. In an emergency call 112.\" to the footer."),
        found("HC-4", "The patient's consent is recorded (for the consultation and for their health data)", TELEMED + ", " + DPDP, h.field(/consent/i) && "prisma/schema.prisma", "Store consentAt when a patient registers or books a teleconsultation."),
        audit && h.find(/\.(auditLog|activityLog)\.create/)
          ? item("HC-5", "Every read or change of health records is logged", TELEMED + " (records)", "done", `${audit.name} rows are written (${h.find(/\.(auditLog|activityLog)\.create/)})`)
          : item("HC-5", "Every read or change of health records is logged", TELEMED + " (records)", audit ? "check" : "missing", audit ? `The ${audit.name} table exists but no code writes to it.` : "Add an AuditLog table and write a row when prescriptions or notes are read or changed."),
        item("HC-6", "A patient can see only their own records", DPDP + " (section 8(5))", attackState, attackState === "done" ? `${attacks.length} logged-in attacks (another user's data, roles ...) were blocked: SECURITY_REPORT.md.` : attackState === "missing" ? "A logged-in attack got through: see SECURITY_REPORT.md." : "The logged-in attacks did not run for this build."),
        item("HC-7", "A prescription goes to a pharmacy only with the patient's explicit consent", TELEMED, "check", "If the site sends prescriptions anywhere, ask the patient each time."),
        item("HC-8", "Consultation records and prescriptions are kept as the guidelines require", TELEMED, "check", "Decide how long you keep them and back the database up."),
      ],
    });
  }

  // ------------------------------------------------------------------------------------------------ selling online
  const sellsOnline = h.routes.includes("/checkout") || c.files.some((f) => f.path === "lib/payments.ts");
  if (sellsOnline) {
    const checkout = h.pageText("/checkout");
    const policy = h.routes.find((r) => /^\/(refunds?|returns?|refund-policy|return-policy|cancellation(-policy)?|cancellations?)$/.test(r));
    const shipping = h.routes.find((r) => /^\/(shipping|delivery|shipping-policy|delivery-policy)$/.test(r));
    const isShop = industry === "shop" || !!h.model(/^Order$/);
    const items: ComplianceItem[] = [
      h.find(/contact\.address/) && h.find(/contact\.(phone|email)/)
        ? item("EC-1", "The business's legal name, address and customer-care contact are shown", ECOM, "done", `Read from the site settings (${h.find(/contact\.address/)}); fill them in on /admin/content.`)
        : item("EC-1", "The business's legal name, address and customer-care contact are shown", ECOM, "check", "Make sure the footer or contact page shows them."),
      found("EC-2", "The grievance officer's name, designation and contact are shown", ECOM, h.find(/grievance officer/i), "Add a \"Grievance officer\" block (name, designation, phone, e-mail) to the contact page and the footer."),
      found("EC-3", "Return, refund, exchange and cancellation terms are published", ECOM, policy ? h.pageOf(policy)?.file ?? policy : null, "Add a /refund-policy page and link it from the footer and the checkout."),
    ];
    if (isShop) items.push(found("EC-4", "Delivery and shipping terms are published", ECOM, shipping ? h.pageOf(shipping)?.file ?? shipping : null, "Add a /shipping page (areas, charges, delivery time)."));
    if (checkout) items.push(found("EC-5", "The total price is shown with its break-up (items, taxes, delivery) before paying", ECOM, /subtotal/i.test(checkout) && /tax|gst|shipping|delivery/i.test(checkout) ? h.pageOf("/checkout")?.file ?? "/checkout" : null, "Show subtotal, taxes and delivery charges on /checkout before the Pay button."));
    items.push(
      found("EC-6", "Terms of use are published", ECOM, h.pageOf("/terms")?.file ?? null, "Add a /terms page."),
      item("EC-7", "Complaints are acknowledged within 48 hours and resolved within one month", ECOM, "check", "This is a promise of the business: decide who answers them."),
    );
    areas.push({ id: "commerce", title: "Selling online (India Consumer Protection (E-Commerce) Rules 2020)", items });
  }

  // ------------------------------------------------------------------------------------------------ food businesses
  if ((industry === "local" || industry === "shop") && FOOD.test(c.idea)) {
    areas.push({
      id: "food",
      title: "Food businesses (FSSAI)",
      items: [
        found("FD-1", "The FSSAI licence or registration number is shown on the website", FSSAI, h.find(/fssai/i, /^(app|components)\//), "Show \"FSSAI Lic. No.\" with your 14-digit number in the footer (setting business.fssai)."),
        found("FD-2", "Each dish carries the veg / non-veg mark", FSSAI, h.find(/isVeg|\bnon-?veg|vegetarian/i, /^(app|components)\//), "Mark every menu item as veg (green) or non-veg (red)."),
        h.find(/allergen/i, /^(app|components)\//)
          ? item("FD-3", "Allergen information is available", FSSAI, "done", h.find(/allergen/i, /^(app|components)\//)!)
          : item("FD-3", "Allergen information is available", FSSAI, "check", "Say on the menu which dishes contain common allergens, or how to ask."),
        item("FD-4", "The number on the website is the same as on your licence, bills and delivery apps", FSSAI, "check", "Enter it exactly as on the certificate."),
      ],
    });
  }

  // ------------------------------------------------------------------------------------------------ location tracking
  if (industry === "tracking" || TRACKING.test(c.idea)) {
    const track = h.pageText("/track");
    const share = h.model(/^(ShareLink|TrackingLink)$/);
    const items: ComplianceItem[] = [
      found("LT-1", "Location is collected only while the person has switched sharing on, and they can see that it is on", DPDP + " (sections 5 and 6)", track && /stop/i.test(track) && /shar/i.test(track) ? h.pageOf("/track")?.file ?? "/track" : null, "The /track page needs Start / Stop sharing and a visible \"Sharing your location\" bar."),
      found("LT-2", "Device keys are stored only as hashes", DPDP + " (rule 6)", h.field(/^(apiKeyHash|keyHash|deviceKeyHash)$/) && "prisma/schema.prisma", "Store hashToken(key) in apiKeyHash, never the key."),
      found("LT-3", "Old location history is deleted", DPDP + " (section 8(7))", h.find(/locationPoint\.deleteMany/i), "Add a cleanup route that deletes LocationPoint rows older than your retention (e.g. 90 days)."),
    ];
    if (share) items.push(found("LT-4", "Links that show a live location expire", DPDP + " (section 8(5))", share.fields.some((f) => f.name === "expiresAt") && "prisma/schema.prisma", "Give ShareLink an expiresAt and refuse expired links."));
    if (/\b(child|kids?|students?|school bus)\b/i.test(c.idea)) items.push(item("LT-5", "Tracking children is allowed for your purpose", DPDP + " (section 9(3), exemptions in the Rules)", "check", "The Act forbids tracking children except where the Rules exempt it (for example for their safety). Ask a lawyer before launch."));
    areas.push({ id: "location", title: "Location tracking (DPDP)", items });
  }
  return areas;
}

export function complianceMarkdown(o: Ctx & { appName: string; buildId: string }): string {
  const areas = complianceAreas(o);
  const all = areas.flatMap((a) => a.items);
  const count = (s: ComplianceStatus) => all.filter((i) => i.status === s).length;
  const lines = [
    `# Compliance checklist: ${o.appName}`,
    "",
    `**${count("done")} done, ${count("missing")} missing, ${count("check")} to check yourself** (build ${o.buildId}).`,
    "",
    "> This checklist was made by code from the website's files. It is **not legal advice and not a certificate**: it shows what the",
    "> code has and what it lacks for the rules that usually apply to this kind of business in India. Laws change and depend on your",
    "> business, so have a lawyer review it before real customers use the site.",
    "",
  ];
  areas.forEach((a, n) => {
    lines.push(`## ${n + 1}. ${a.title}`, "", table(["#", "Requirement", "Source", "Status", "Where / what to do"], a.items.map((i) => [i.id, i.title, i.source, LABEL[i.status], i.note])), "");
  });
  lines.push(
    "## What the statuses mean",
    "",
    "- **✅ Done**: the code has it; the file is named so you can see it.",
    "- **❌ Missing**: the code does not have it; the last column says what to add (or ask Build_Core to add it).",
    "- **👀 Check yourself**: code cannot see it (a process, a promise, a fact about your business).",
    "",
    "If you change the code, this list no longer describes it: build the documents again from the studio.",
    "",
  );
  return lines.join("\n");
}
