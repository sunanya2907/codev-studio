"use client";
// A map of one place (shop, clinic, office ...) with a "Get directions" button. No API key needed. Written by Build_Core.
//   <PlaceMap address={settings["contact.address"]} lat={settings["contact.lat"]} lng={settings["contact.lng"]} label={siteName} />
import { directionsUrl, mapEmbedUrl, type Place } from "@/lib/maps";

type Props = Place & { zoom?: number; className?: string; height?: number };

export default function PlaceMap({ lat, lng, address, label, zoom = 15, className, height = 320 }: Props) {
  const src = mapEmbedUrl({ lat, lng, address }, zoom);
  const directions = directionsUrl({ lat, lng, address });
  const name = String(label || address || "Our location").slice(0, 120);
  if (!src) return null; // nothing to show yet (the owner has not entered an address)
  return (
    <div className={className ?? "space-y-2"}>
      <div className="overflow-hidden rounded-xl border">
        <iframe title={"Map: " + name} src={src} width="100%" height={height} style={{ border: 0, display: "block" }} loading="lazy" referrerPolicy="no-referrer-when-downgrade" allowFullScreen />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {address ? <p className="text-sm text-gray-700">{address}</p> : <span />}
        {directions && (
          <a href={directions} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg bg-black px-4 py-2 text-sm font-semibold text-white">
            Get directions
          </a>
        )}
      </div>
    </div>
  );
}
