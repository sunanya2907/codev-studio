import "server-only";
// The business details the Terms and the Privacy Notice show (India: Consumer Protection (E-Commerce) Rules 2020 and the DPDP
// Act need a legal name, an address, a contact and a grievance officer on the site). Read at request time from settings, so a
// change needs no rebuild. README: "Privacy and consent".
export type LegalDetails = {
  name: string;
  address: string | null;
  email: string | null;
  grievanceOfficer: string | null;
  grievanceEmail: string | null;
  /** settings that are still missing (shown to admins on /admin, never to visitors) */
  missing: string[];
};

const clean = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;

export function legalDetails(env: Record<string, string | undefined> = process.env): LegalDetails {
  const email = clean(env.CONTACT_EMAIL) ?? clean(env.NEXT_PUBLIC_CONTACT_EMAIL);
  const d = {
    name: clean(env.LEGAL_NAME) ?? "Build_Core",
    address: clean(env.BUSINESS_ADDRESS),
    email,
    grievanceOfficer: clean(env.GRIEVANCE_OFFICER_NAME),
    grievanceEmail: clean(env.GRIEVANCE_EMAIL) ?? email,
  };
  const missing = [
    !clean(env.LEGAL_NAME) && "LEGAL_NAME",
    !d.address && "BUSINESS_ADDRESS",
    !d.email && "CONTACT_EMAIL",
    !d.grievanceOfficer && "GRIEVANCE_OFFICER_NAME",
  ].filter(Boolean) as string[];
  return { ...d, missing };
}
