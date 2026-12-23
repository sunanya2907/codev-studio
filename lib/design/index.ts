// Design system of the websites Build_Core GENERATES (Phase 3): a colour theme chosen for the idea (app/theme.css), ready-made
// components (components/ui/*, real files under blocks/design/), and pictures for every image slot (lib/site-images.ts: stock photos
// found when the site was built, or pictures generated in the site's colours). All written by code; the AI only uses them.
//
// Pure module (no "server-only"): the pipeline, the customize route and the tests use it. Finding stock photos needs the network
// and an API key: lib/design/images.ts.
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { hex, pickTheme, THEME_IDS, THEMES, type Theme, type ThemeId } from "@/lib/design/themes";
import { DESIGN_COMPONENT_PATHS, designProtectedPaths, IMAGES_PATH, THEME_PATH, themeCss } from "@/lib/design/catalog";
import { TOKEN_VARS } from "@/lib/design/tailwind";

export { pickTheme, THEMES, THEME_IDS, type Theme, type ThemeId } from "@/lib/design/themes";
export { DESIGN_COMPONENT_PATHS, designProtectedPaths, IMAGES_PATH, THEME_PATH, themeCss } from "@/lib/design/catalog";

export const IMAGE_SLOTS = ["hero", "about", "contact", "gallery1", "gallery2", "gallery3", "gallery4", "gallery5", "gallery6"] as const;
export type ImageSlot = (typeof IMAGE_SLOTS)[number];
export type SiteImage = { src: string; alt: string; credit?: { name: string; url: string; source: "Pexels" | "Unsplash"; sourceUrl: string } };

const DESIGN = "design";
const MARK = /\/\*\s*bc-theme:\s*([a-z]+)\s*\*\//;

/** The theme a part of a project already uses (its app/theme.css names it), or null. */
export function themeOf(frontend: string): ThemeId | null {
  const f = parseFiles(frontend, "app/page.tsx").find((x) => x.path === THEME_PATH);
  const id = f && MARK.exec(f.content)?.[1];
  return id && (THEME_IDS as string[]).includes(id) ? (id as ThemeId) : null;
}

// ------------------------------------------------------------------------------------------------------------ site-images.ts
const safeStr = (s: string, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const httpsFrom = (url: string, hosts: string[]) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && hosts.includes(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
};
const PHOTO_HOSTS = ["images.pexels.com", "images.unsplash.com"];
const CREDIT_HOSTS = ["www.pexels.com", "pexels.com", "unsplash.com"];

/** Only well-formed photos from the two stock libraries, with complete credits, get into a project. */
export function cleanImage(img: SiteImage | null | undefined): SiteImage | null {
  if (!img) return null;
  const src = httpsFrom(img.src, PHOTO_HOSTS);
  if (!src) return null;
  const c = img.credit;
  if (!c) return null;
  const url = httpsFrom(c.url, CREDIT_HOSTS);
  const sourceUrl = httpsFrom(c.sourceUrl, CREDIT_HOSTS);
  if (!url || !sourceUrl || (c.source !== "Pexels" && c.source !== "Unsplash")) return null;
  return { src, alt: safeStr(img.alt, 160), credit: { name: safeStr(c.name, 80) || c.source, url, source: c.source, sourceUrl } };
}

export function siteImagesSource(theme: Theme, picked: Partial<Record<ImageSlot, SiteImage>> = {}): string {
  const clean = Object.fromEntries(IMAGE_SLOTS.map((s) => [s, cleanImage(picked[s])]).filter(([, v]) => v)) as Partial<Record<ImageSlot, SiteImage>>;
  const colors = [hex(theme.colors.primary), hex(theme.colors.accent), hex(theme.colors.surface)];
  return `// Pictures of this site, one per slot (Build_Core design system). Written by code when the site was built: stock photos with
// their credits (Pexels / Unsplash license: free to use, credit shown), or, for slots without a photo, a picture generated in the
// site's colours. Pages show them with <SmartImage slot="..." /> (components/ui/SmartImage.tsx). The owner's own images win.
export type ImageSlot = ${IMAGE_SLOTS.map((s) => JSON.stringify(s)).join(" | ")};
export type SiteImage = { src: string; alt: string; credit?: { name: string; url: string; source: "Pexels" | "Unsplash"; sourceUrl: string } };

const PHOTOS: Partial<Record<ImageSlot, SiteImage>> = ${JSON.stringify(clean, null, 2)};

const COLORS = ${JSON.stringify(colors)};

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A soft abstract picture in the site's colours (decorative: empty alt text). */
function art(slot: ImageSlot): SiteImage {
  const h = hash(slot);
  const [a, b, c] = COLORS;
  const circles = [0, 1, 2]
    .map((i) => {
      const x = (h >> (i * 5)) % 1200;
      const y = (h >> (i * 7 + 3)) % 675;
      const r = 120 + ((h >> (i * 3)) % 220);
      return "<circle cx='" + x + "' cy='" + y + "' r='" + r + "' fill='" + (i % 2 ? c : b) + "' fill-opacity='0.45'/>";
    })
    .join("");
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1200 675'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='" +
    a +
    "'/><stop offset='1' stop-color='" +
    b +
    "'/></linearGradient></defs><rect width='1200' height='675' fill='url(#g)'/>" +
    circles +
    "</svg>";
  return { src: "data:image/svg+xml," + encodeURIComponent(svg), alt: "" };
}

export function siteImage(slot: ImageSlot): SiteImage {
  return PHOTOS[slot] ?? art(slot);
}
`;
}

// -------------------------------------------------------------------------------------------------------------- applyDesign
const LAYOUT = "app/layout.tsx";
const THEME_IMPORT = 'import "./theme.css";';

/** Makes sure the root layout loads the theme, right after globals.css (so the theme wins over an AI-written globals.css). */
export function withThemeImport(layout: string): string {
  if (/import\s+["']\.\/theme\.css["']/.test(layout)) return layout;
  const globals = /^import\s+["']\.\/globals\.css["'];?[ \t]*$/m.exec(layout);
  if (globals) return layout.slice(0, globals.index + globals[0].length) + "\n" + THEME_IMPORT + layout.slice(globals.index + globals[0].length);
  const directive = /^\s*(["'])use client\1;?[ \t]*\r?\n/.exec(layout);
  return directive ? directive[0] + THEME_IMPORT + "\n" + layout.slice(directive[0].length) : THEME_IMPORT + "\n" + layout;
}

export type DesignChoice = { theme: ThemeId; images?: Partial<Record<ImageSlot, SiteImage>> };

/** The design a part of a project keeps: its own theme (if it names one) and its own pictures; otherwise the idea's theme. */
export function designFor(frontend: string, idea: string): DesignChoice {
  return { theme: themeOf(frontend) ?? pickTheme(idea) };
}

/**
 * Writes the design system into the frontend part of a project: the components, app/theme.css, lib/site-images.ts (new pictures
 * when given, otherwise the ones it already has, otherwise generated ones) and the theme import in app/layout.tsx. Idempotent.
 */
export function applyDesign(frontend: string, choice: DesignChoice): string {
  const files: GenFile[] = frontend.trim() ? parseFiles(frontend, "app/page.tsx") : [];
  if (!files.length && frontend.trim()) return frontend;
  const theme = THEMES[choice.theme] ?? THEMES.indigo;
  const index = new Map(files.map((f, i) => [f.path, i]));
  const put = (path: string, content: string) => {
    const i = index.get(path);
    if (i === undefined) {
      index.set(path, files.length);
      files.push({ path, content: content.trim() });
    } else files[i] = { path, content: content.trim() };
  };
  for (const p of DESIGN_COMPONENT_PATHS) put(p, BLOCK_SOURCES[DESIGN][p]);
  put(THEME_PATH, themeCss(theme));
  const existingImages = files.find((f) => f.path === IMAGES_PATH);
  if (choice.images || !existingImages) put(IMAGES_PATH, siteImagesSource(theme, choice.images ?? {}));
  else if (!existingImages.content.includes(JSON.stringify([hex(theme.colors.primary), hex(theme.colors.accent), hex(theme.colors.surface)]))) {
    // the theme changed: keep the photos, recolour the generated pictures
    const photos = /const PHOTOS: Partial<Record<ImageSlot, SiteImage>> = (\{[\s\S]*?\n\});\n/.exec(existingImages.content)?.[1];
    let kept: Partial<Record<ImageSlot, SiteImage>> = {};
    try {
      kept = photos ? JSON.parse(photos) : {};
    } catch {
      kept = {};
    }
    put(IMAGES_PATH, siteImagesSource(theme, kept));
  }
  const layout = files.find((f) => f.path === LAYOUT);
  if (layout) put(LAYOUT, withThemeImport(layout.content));
  return serializeFiles(files);
}

// ------------------------------------------------------------------------------------------------------------------ rules
export const DESIGN_RULES = (theme: ThemeId) => `
DESIGN SYSTEM (provided by code; never write components/ui/*, lib/site-images.ts or app/theme.css). This site uses the "${theme}" theme.
- Colours come ONLY from the theme: bg-background, text-foreground, bg-surface, bg-muted, text-muted-foreground, border-border, bg-primary + text-primary-foreground, bg-accent + text-accent-foreground, text-success, text-danger, bg-danger, with opacity where needed (bg-primary/10, border-primary/30). Do NOT use fixed palette colours (bg-slate-900, text-gray-500, bg-blue-600, #hex ...); only black/white overlays such as bg-black/50 are fine. Headings use font-heading, cards and buttons rounded-theme.
- Components (default exports unless named): import Button, { ButtonLink } from "@/components/ui/Button"; import Card from "@/components/ui/Card"; import Field, { Input, Textarea, Select } from "@/components/ui/Field" (<Field label="Email" error={errors.email}><Input type="email" ... /></Field>); import Badge from "@/components/ui/Badge"; import Alert from "@/components/ui/Alert"; import Modal from "@/components/ui/Modal" (EVERY dialog: <Modal open={open} onClose={close} title="...">, it already has X, Esc, backdrop and scroll lock); import { Container, Section, PageHeader } from "@/components/ui/Layout" (PageHeader with back={{ href, label }} on every page except home); import { Spinner, EmptyState, Skeleton } from "@/components/ui/States"; import SmartImage from "@/components/ui/SmartImage".
- Their EXACT props (use these names, nothing else): <Button variant="primary|secondary|outline|ghost|danger" size="sm|md|lg" loading={bool}> (ButtonLink: href + the same); <Badge tone="neutral|primary|success|danger|warning">; <Alert tone="info|success|error|warning" title="...">text</Alert>; <PageHeader title="..." subtitle="..." back={{ href, label }} actions={...} />; <EmptyState title="..." text="..." action={...} />; <Spinner label="Loading orders" />; <Card className="...">; <Field label hint error required>; <Modal open onClose title footer size="sm|md|lg">. Badge and Alert take tone (not variant); PageHeader takes subtitle and EmptyState takes text (not description); Spinner takes label (not size).
- Pictures: the home hero uses <SmartImage slot="hero" src={settings["hero.image"]} alt="<what it shows>" className="aspect-[16/9] w-full" priority />; the about page slot "about", the contact page slot "contact"; feature cards, categories and galleries without their own image use slots "gallery1" to "gallery6". Images from the database are shown with SmartImage too (<SmartImage slot="gallery1" src={product.imageUrl} alt={product.name} />), so a missing image is never a broken picture. Never use placeholder image services or made-up image URLs. Every image has a meaningful alt text.
- To change the colour theme (only when asked), write app/theme.css containing only the line /* bc-theme: <id> */ with one of: ${THEME_IDS.join(", ")}.`;

/** Fixed palette colours in a page (the design system's tokens should be used instead). */
const FIXED = /\b(?:bg|text|border|from|via|to|ring|fill|stroke|divide|outline|decoration|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g;

export type DesignIssue = { file: string; message: string };

/** Pages that ignore the theme (many fixed palette colours): one repair-pass finding per file. */
export function designIssues(frontend: string, threshold = 8): DesignIssue[] {
  const owned = designProtectedPaths();
  return parseFiles(frontend, "app/page.tsx")
    .filter((f) => /\.(tsx|jsx)$/.test(f.path) && !owned.has(f.path) && !f.path.startsWith("components/admin/ImageUpload"))
    .map((f) => ({ f, n: (f.content.match(FIXED) ?? []).length }))
    .filter(({ n }) => n >= threshold)
    .map(({ f, n }) => ({ file: f.path, message: `Uses ${n} fixed colours (like bg-slate-900 or text-gray-500) instead of the theme. Use bg-background, bg-surface, text-foreground, text-muted-foreground, border-border, bg-primary / text-primary-foreground, bg-accent ...` }));
}

/** Every variable the Tailwind colours use is set by every theme (a missing one would make a colour invisible). */
export const themeDefines = (theme: Theme) => TOKEN_VARS.every((v) => themeCss(theme).includes(`--bc-${v}:`));
