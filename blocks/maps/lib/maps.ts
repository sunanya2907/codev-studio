// Map and directions links for a place, without any API key. Written by Build_Core, not by the AI.
// With coordinates the map is OpenStreetMap; with only an address it is Google Maps' public embed. "Get directions" opens
// Google Maps' official directions link (it works in the browser and in the Google Maps app on a phone).
export type Place = { lat?: number | string | null; lng?: number | string | null; address?: string | null; label?: string | null };

export function coords(p: Place): { lat: number; lng: number } | null {
  if (p.lat === null || p.lat === undefined || p.lng === null || p.lng === undefined || p.lat === "" || p.lng === "") return null;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null; // an empty setting, not a place in the ocean
  return { lat, lng };
}

const address = (p: Place) => String(p.address ?? "").replace(/\s+/g, " ").trim().slice(0, 300);

/** The address of the map to show in an <iframe>, or null when the place has neither valid coordinates nor an address. */
export function mapEmbedUrl(p: Place, zoom = 15): string | null {
  const c = coords(p);
  if (c) {
    const z = Math.min(19, Math.max(3, Math.round(zoom)));
    const d = 360 / Math.pow(2, z) / 2; // half the visible width in degrees at this zoom
    const bbox = [c.lng - d, c.lat - d / 2, c.lng + d, c.lat + d / 2].map((n) => n.toFixed(6)).join(",");
    return "https://www.openstreetmap.org/export/embed.html?bbox=" + encodeURIComponent(bbox) + "&layer=mapnik&marker=" + encodeURIComponent(c.lat.toFixed(6) + "," + c.lng.toFixed(6));
  }
  const a = address(p);
  return a ? "https://www.google.com/maps?q=" + encodeURIComponent(a) + "&output=embed" : null;
}

/** Google Maps directions to the place (official "Maps URLs" format). */
export function directionsUrl(p: Place): string | null {
  const c = coords(p);
  const dest = c ? c.lat.toFixed(6) + "," + c.lng.toFixed(6) : address(p);
  return dest ? "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(dest) : null;
}
