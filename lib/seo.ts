// SEO that every generated website gets by code, so it never depends on the AI remembering it:
// - app/sitemap.ts: every public page (no private areas, no [id] pages, no API), on the site's own address (NEXT_PUBLIC_APP_URL)
// - app/robots.ts: search engines may read the public pages, not the private ones (admin, dashboard, checkout, account ...)
// - a page title for every page written as a client component ("use client" pages cannot export metadata): a small layout.tsx
//   next to it that only sets the title ("Doctors | Clinic"). Never when that folder already has a layout.
// - the root layout's metadata (title template, description from the SRS, Open Graph, metadataBase): lib/scaffold.ts
// Runs in the browser too (lib/project.ts): no Node-only imports here.
import type { GenFile } from "@/lib/files";

export const SITEMAP_PATH = "app/sitemap.ts";
export const ROBOTS_PATH = "app/robots.ts";

/** Areas no search engine should list (and robots.txt asks them not to). */
export const PRIVATE_PREFIXES = ["/admin", "/dashboard", "/account", "/profile", "/settings", "/checkout", "/cart", "/orders", "/login", "/register", "/signup", "/reset-password", "/forgot-password", "/verify", "/api", "/my-"];
const isPrivate = (route: string) => PRIVATE_PREFIXES.some((p) => (p.endsWith("-") ? route.startsWith(p) : route === p || route.startsWith(p + "/")));

/** "app/(shop)/products/page.tsx" -> "/products"; null for files that are not pages. */
export function routeOfPage(path: string): string | null {
  const m = /^app\/(?:(.*)\/)?page\.(tsx|jsx|ts|js)$/.exec(path);
  if (!m) return null;
  const segs = (m[1] ?? "").split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  return "/" + segs.join("/");
}

/** The public pages a sitemap lists: static, not private. */
export function publicRoutes(paths: string[]): string[] {
  const routes = paths.map(routeOfPage).filter((r): r is string => r !== null && !r.includes("[") && !r.split("/").some((s) => s.startsWith("_")) && !isPrivate(r));
  return [...new Set(routes)].sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
}

const BASE_URL_SOURCE = `function siteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  try {
    return new URL(raw).origin;
  } catch {
    return "http://localhost:3000";
  }
}`;

export function sitemapSource(routes: string[]): string {
  return `import type { MetadataRoute } from "next";

// Written by Build_Core from the site's pages. Pages behind a login and pages with an id in the address are not listed.
const ROUTES: string[] = ${JSON.stringify(routes)};

${BASE_URL_SOURCE}

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return ROUTES.map((route) => ({
    url: base + (route === "/" ? "" : route),
    changeFrequency: route === "/" ? "weekly" : "monthly",
    priority: route === "/" ? 1 : 0.7,
  }));
}
`;
}

export function robotsSource(): string {
  return `import type { MetadataRoute } from "next";

// Written by Build_Core: search engines may read the public pages, not the private areas.
${BASE_URL_SOURCE}

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ${JSON.stringify(PRIVATE_PREFIXES.map((p) => (p.endsWith("-") ? p : p + "/")).concat(PRIVATE_PREFIXES.filter((p) => !p.endsWith("-"))).sort())} }],
    sitemap: base + "/sitemap.xml",
    host: base,
  };
}
`;
}

/** "/doctors/new-patient" -> "New Patient"; "/" -> null (the home page uses the site name). */
export function pageTitle(route: string): string | null {
  const last = route.split("/").filter((s) => s && !s.startsWith("[")).pop();
  if (!last) return null;
  return last.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim() || null;
}

export function titleLayoutSource(title: string): string {
  return `import type { Metadata } from "next";
import type { ReactNode } from "react";

// Written by Build_Core: the page itself is a client component, so its title is set here ("${title.replace(/"/g, "")} | site name").
export const metadata: Metadata = { title: ${JSON.stringify(title)} };

export default function Layout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
`;
}

/** The SEO files a project gets. Never replaces a file the project already has. */
export function seoFiles(files: GenFile[]): GenFile[] {
  const have = new Set(files.map((f) => f.path));
  const out: GenFile[] = [];
  if (!have.has(SITEMAP_PATH) && !have.has("app/sitemap.xml")) out.push({ path: SITEMAP_PATH, content: sitemapSource(publicRoutes([...have])) });
  if (!have.has(ROBOTS_PATH) && !have.has("app/robots.txt")) out.push({ path: ROBOTS_PATH, content: robotsSource() });
  for (const f of files) {
    const route = routeOfPage(f.path);
    if (!route || route === "/") continue;
    if (!/^\s*["']use client["']/.test(f.content)) continue; // a server page can export its own metadata
    const dir = f.path.replace(/\/page\.(tsx|jsx|ts|js)$/, "");
    if (["tsx", "jsx", "ts", "js"].some((e) => have.has(`${dir}/layout.${e}`))) continue;
    const title = pageTitle(route);
    if (title) out.push({ path: `${dir}/layout.tsx`, content: titleLayoutSource(title) });
  }
  return out;
}

/** A short description for search results, from the SRS: its first real sentence(s), at most 160 characters. */
export function siteDescription(spec: string, appName: string): string {
  const fallback = `${appName}: website`;
  const text = spec
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("|") && !l.startsWith("```") && !/^[-*]{3,}$/.test(l))
    .map((l) => l.replace(/^[-*+]\s+|^\d+\.\s+/, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"))
    .find((l) => l.length >= 40 && !/^(version|date|author|status)\s*:/i.test(l));
  if (!text) return fallback;
  if (text.length <= 160) return text;
  const cut = text.slice(0, 157);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 100)).replace(/[,;:\s]+$/, "") + "...";
}

/** What every page must do for accessibility (WCAG 2.1 A/AA basics) and SEO: given to the frontend agents, checked by lib/build/audit.ts. */
export const A11Y_SEO_RULES = `
ACCESSIBILITY AND SEO (checked automatically; a page that breaks the first five rules is sent back for repair):
- Every <img>/<Image>/<SmartImage> has alt: what it shows, or alt="" when purely decorative.
- Every input, select and textarea has a label: <Field label="..."> around it, or <label htmlFor="id"> with the same id, or aria-label. A placeholder is not a label.
- Every button and link has a name: visible text, or aria-label="..." when it only shows an icon (close X, cart, menu, social icons).
- Never a positive tabIndex (only 0 or -1). Anything clickable is a <button type="button"> or a <Link>, never a <div onClick>.
- Each page has exactly one main heading (<h1> or PageHeader), headings in order (h1, then h2, then h3), and its content inside <main>.
- Server pages (no "use client") export const metadata = { title: "<Page name>", description: "<one sentence>" }; client pages get their title by code. Never write app/sitemap.ts or app/robots.ts (provided by code).`;
