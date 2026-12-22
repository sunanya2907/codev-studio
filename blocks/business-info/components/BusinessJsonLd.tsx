"use client";
// The business's details as schema.org data, so Google search and Maps can show its name, address, phone and opening hours.
// Written by Build_Core. Put it on the home page:
//   <BusinessJsonLd name={s["site.name"]} type={s["business.type"]} phone={s["contact.phone"]} address={s["contact.address"]}
//     lat={s["contact.lat"]} lng={s["contact.lng"]} hours={s["business.hours"]} priceRange={s["business.priceRange"]} image={s["hero.image"]}
//     url={process.env.NEXT_PUBLIC_APP_URL} />
// The text is escaped by lib/local-business.ts (jsonLdText), so no setting can break out of the script tag.
import { businessJsonLd, jsonLdText, type BusinessInfo } from "@/lib/local-business";

export default function BusinessJsonLd(props: BusinessInfo) {
  const data = businessJsonLd(props); // the same on the server and in the browser, so nothing changes when the page wakes up
  if (!data) return null;
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}
