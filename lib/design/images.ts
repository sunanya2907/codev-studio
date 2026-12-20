import "server-only";
// Stock photos for a generated website's image slots, found once when the site is built. Free to use under the Pexels and Unsplash
// licenses, each shown with the credit those libraries ask for. Needs a free API key in the studio's environment:
//   PEXELS_API_KEY        (https://www.pexels.com/api/)        used first
//   UNSPLASH_ACCESS_KEY   (https://unsplash.com/developers)    used when there is no Pexels key
// Without a key, or when the library does not answer in time, the site gets pictures generated in its colours instead (the build
// never waits long and never fails because of photos). The key is only used here, on the server: it never reaches a generated site.
import { cleanImage, IMAGE_SLOTS, type ImageSlot, type SiteImage } from "@/lib/design";
import type { ThemeId } from "@/lib/design/themes";

/* eslint-disable @typescript-eslint/no-explicit-any -- the photo libraries' JSON has no fixed shape; every field is checked before use (cleanImage) */

export type ImageQueries = { hero: string; about: string; contact: string; gallery: string[] };
type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export const imageProvider = (env: Env = process.env): "pexels" | "unsplash" | null => (env.PEXELS_API_KEY?.trim() ? "pexels" : env.UNSPLASH_ACCESS_KEY?.trim() ? "unsplash" : null);

// When the AI gives no usable search words: what each theme's kind of business usually shows.
const DEFAULTS: Record<ThemeId, ImageQueries> = {
  indigo: { hero: "modern office team laptop", about: "team meeting", contact: "office desk", gallery: ["laptop workspace", "team collaboration", "software dashboard"] },
  ocean: { hero: "doctor clinic patient", about: "medical team", contact: "clinic reception", gallery: ["doctor consultation", "medical equipment", "healthy lifestyle"] },
  saffron: { hero: "indian food spread", about: "chef cooking kitchen", contact: "restaurant interior", gallery: ["indian sweets", "spices market", "street food"] },
  forest: { hero: "green farm field", about: "farmer harvest", contact: "plant nursery", gallery: ["fresh vegetables", "organic produce", "green leaves"] },
  royal: { hero: "students classroom", about: "teacher students", contact: "school building", gallery: ["library books", "students studying", "school campus"] },
  rose: { hero: "beauty salon", about: "stylist at work", contact: "boutique interior", gallery: ["makeup products", "fashion clothing", "flowers bouquet"] },
  slate: { hero: "architecture minimal", about: "professional portrait office", contact: "city office building", gallery: ["design studio", "camera photography", "workspace desk"] },
  midnight: { hero: "neon lights night", about: "concert crowd", contact: "city night", gallery: ["gaming setup", "dj party", "night skyline"] },
};

/** One short AI call: search words for the photos of this site (in English, concrete, no brand names). */
export const imageQueriesPrompt = (idea: string) => `Give stock-photo search words for the website of this business idea:
"${idea.slice(0, 1500)}"
Answer ONLY with JSON: {"hero": "...", "about": "...", "contact": "...", "gallery": ["...", "...", "..."]}
Each value: 2 to 5 plain English words naming what a photo should SHOW (people, products, places), concrete and realistic for India
when the idea is Indian. No brand names, no text, no logos, no famous people.`;

const words = (s: unknown) =>
  typeof s === "string"
    ? s
        .replace(/[^\p{L}\p{N} ]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .slice(0, 6)
        .join(" ")
        .slice(0, 60)
    : "";

export function parseImageQueries(text: string, theme: ThemeId): ImageQueries {
  const d = DEFAULTS[theme] ?? DEFAULTS.indigo;
  let j: any = null;
  try {
    j = JSON.parse((text.match(/\{[\s\S]*\}/) ?? [""])[0]);
  } catch {
    j = null;
  }
  const gallery = (Array.isArray(j?.gallery) ? j.gallery : []).map(words).filter(Boolean).slice(0, 3);
  return { hero: words(j?.hero) || d.hero, about: words(j?.about) || d.about, contact: words(j?.contact) || d.contact, gallery: gallery.length ? gallery : d.gallery };
}

async function getJson(fetchFn: Fetch, url: string, headers: Record<string, string>, timeoutMs: number): Promise<any> {
  try {
    const r = await fetchFn(url, { headers, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function searchPexels(fetchFn: Fetch, key: string, query: string, n: number, timeoutMs: number): Promise<SiteImage[]> {
  const url = "https://api.pexels.com/v1/search?" + new URLSearchParams({ query, per_page: String(n), orientation: "landscape", size: "medium" });
  const d = await getJson(fetchFn, url, { Authorization: key }, timeoutMs);
  const photos: any[] = Array.isArray(d?.photos) ? d.photos : [];
  return photos
    .map((p) => cleanImage({ src: p?.src?.landscape || p?.src?.large, alt: p?.alt || query, credit: { name: p?.photographer || "Pexels", url: p?.photographer_url || p?.url, source: "Pexels", sourceUrl: p?.url } }))
    .filter((x): x is SiteImage => !!x);
}

const UTM = "utm_source=build_core&utm_medium=referral";
async function searchUnsplash(fetchFn: Fetch, key: string, query: string, n: number, timeoutMs: number): Promise<SiteImage[]> {
  const url = "https://api.unsplash.com/search/photos?" + new URLSearchParams({ query, per_page: String(n), orientation: "landscape", content_filter: "high" });
  const headers = { Authorization: "Client-ID " + key, "Accept-Version": "v1" };
  const d = await getJson(fetchFn, url, headers, timeoutMs);
  const results: any[] = Array.isArray(d?.results) ? d.results : [];
  const picked: SiteImage[] = [];
  for (const p of results) {
    const img = cleanImage({
      src: typeof p?.urls?.regular === "string" ? p.urls.regular : "",
      alt: p?.alt_description || p?.description || query,
      credit: { name: p?.user?.name || "Unsplash", url: (p?.user?.links?.html || "https://unsplash.com") + "?" + UTM, source: "Unsplash", sourceUrl: "https://unsplash.com/?" + UTM },
    });
    if (!img) continue;
    picked.push(img);
    // Unsplash asks apps to report a photo that is used (its "download" endpoint): fire and forget
    const ping = typeof p?.links?.download_location === "string" && p.links.download_location.startsWith("https://api.unsplash.com/") ? p.links.download_location : null;
    if (ping) void getJson(fetchFn, ping, headers, timeoutMs);
  }
  return picked;
}

/**
 * Finds photos for every slot: hero, about, contact (one search each) and gallery1..6 (from the gallery searches). Slots without a
 * photo are simply left out (lib/site-images.ts generates a picture for them). Never throws.
 */
export async function findImages(queries: ImageQueries, opts: { env?: Env; fetchFn?: Fetch; timeoutMs?: number } = {}): Promise<Partial<Record<ImageSlot, SiteImage>>> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const provider = imageProvider(env);
  if (!provider) return {};
  const key = String(provider === "pexels" ? env.PEXELS_API_KEY : env.UNSPLASH_ACCESS_KEY).trim();
  const search = (q: string, n: number) => (provider === "pexels" ? searchPexels(fetchFn, key, q, n, timeoutMs) : searchUnsplash(fetchFn, key, q, n, timeoutMs));
  try {
    const [hero, about, contact, ...gallery] = await Promise.all([search(queries.hero, 3), search(queries.about, 3), search(queries.contact, 3), ...queries.gallery.slice(0, 3).map((q) => search(q, 4))]);
    const used = new Set<string>();
    const first = (list: SiteImage[]) => {
      const img = list.find((x) => !used.has(x.src));
      if (img) used.add(img.src);
      return img;
    };
    const out: Partial<Record<ImageSlot, SiteImage>> = {};
    const set = (slot: ImageSlot, img: SiteImage | undefined) => {
      if (img) out[slot] = img;
    };
    set("hero", first(hero));
    set("about", first(about));
    set("contact", first(contact));
    // two gallery pictures per gallery search, in turn, without repeats
    const pool = gallery.flat();
    for (const slot of IMAGE_SLOTS.filter((s) => s.startsWith("gallery"))) set(slot, first(pool));
    return out;
  } catch {
    return {};
  }
}
