// Website or App: the user chooses what to build. An App build is the same full-stack project (same agents, same checks), shaped as a
// mobile app: app screens instead of a marketing site, and a bottom tab bar as the main navigation. Every project already installs on
// phones (lib/app-shell.ts); an App build is designed for it.
//
// The tab bar is written by code, not by the AI (the AI is unreliable at keeping navigation consistent): its tabs are taken from the
// pages that really exist, so a page added later (completion pass, customization) shows up when the tab bar is written again. The file
// components/AppTabBar.tsx also marks a project as an App build (no database change). Pure functions: also used in the browser.
import { parseFiles, serializeFiles, type GenFile } from "@/lib/files";

export type BuildKind = "website" | "app";
export const BUILD_KINDS: readonly BuildKind[] = ["website", "app"];
export const parseBuildKind = (v: unknown): BuildKind => (v === "app" ? "app" : "website");

export const APP_TABBAR_PATH = "components/AppTabBar.tsx";
export const APP_TABBAR = "AppTabBar";
const MARKER = "Build_Core app tab bar";

export const isAppProject = (files: readonly GenFile[]) => files.some((f) => f.path === APP_TABBAR_PATH && f.content.includes(MARKER));
export const isAppFrontend = (frontend: string | null | undefined) => !!frontend && frontend.includes(`=== FILE: ${APP_TABBAR_PATH} ===`) && frontend.includes(MARKER);

export type AppTab = { href: string; label: string; icon: string };

// Pages that are never tabs: sign-in steps, admin, legal, one-off steps of a flow, marketing pages.
const NOT_A_TAB = /^\/(admin|login|log-in|signin|sign-in|register|signup|sign-up|logout|forgot|forgot-password|reset|reset-password|verify|verify-email|privacy|terms|cookies|about|about-us|contact|faq|features|pricing|checkout|success|cancel|payment|thank-you|thanks|onboarding|not-found|offline|api)(\/|$)/;
// The order tabs are picked in (earlier = more important); profile-like pages go last.
const PRIORITY: [RegExp, string][] = [
  [/^\/dashboard$/, "LayoutDashboard"],
  [/^\/(orders|my-orders)$/, "Package"],
  [/^\/(bookings|my-bookings|reservations)$/, "CalendarDays"],
  [/^\/(appointments|my-appointments)$/, "Stethoscope"],
  [/^\/(menu|food)$/, "UtensilsCrossed"],
  [/^\/(shop|store|products|catalog|catalogue)$/, "ShoppingBag"],
  [/^\/(courses|classes|lessons|learn)$/, "BookOpen"],
  [/^\/(events|tickets)$/, "Ticket"],
  [/^\/(explore|browse|discover|listings|properties|jobs|services)$/, "Compass"],
  [/^\/search$/, "Search"],
  [/^\/(cart|basket)$/, "ShoppingCart"],
  [/^\/(wishlist|favorites|favourites|saved)$/, "Heart"],
  [/^\/(messages|chat|inbox)$/, "MessageCircle"],
  [/^\/(notifications|alerts)$/, "Bell"],
  [/^\/(track|tracking|map)$/, "MapPin"],
  [/^\/(invoices|bills|payments-history|transactions)$/, "Receipt"],
];
const PROFILE: [RegExp, string][] = [
  [/^\/(profile|me|my-profile)$/, "User"],
  [/^\/(account|my-account)$/, "User"],
  [/^\/settings$/, "Settings"],
];
export const TAB_ICONS = ["Home", "LayoutGrid", ...new Set([...PRIORITY, ...PROFILE].map(([, i]) => i))];

/** Static page routes of a project ("/", "/orders" ...): route groups removed, dynamic and parallel routes left out. */
export function pageRoutesOf(files: readonly GenFile[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const m = /^app\/(.*?)\/?page\.(tsx|jsx|ts|js)$/.exec(f.path);
    if (!m) continue;
    const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
    if (segs.some((s) => s.startsWith("[") || s.startsWith("@") || s.startsWith("_"))) continue;
    out.add("/" + segs.join("/"));
  }
  return [...out].sort();
}

export function tabLabel(route: string): string {
  if (route === "/") return "Home";
  const last = route.split("/").pop() || "";
  const words = last.replace(/^my-/, "").split(/[-_]+/).filter(Boolean);
  let label = words.join(" ");
  if (label.length > 11) label = words[0];
  label = label.slice(0, 11);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The bottom tabs for these pages: Home first, up to 3 main sections, then the profile page; at most 5. */
export function appTabs(files: readonly GenFile[]): AppTab[] {
  const routes = pageRoutesOf(files).filter((r) => r === "/" || !NOT_A_TAB.test(r));
  const tabs: AppTab[] = [];
  if (routes.includes("/")) tabs.push({ href: "/", label: "Home", icon: "Home" });
  const profile = PROFILE.map(([re, icon]) => ({ r: routes.find((x) => re.test(x)), icon })).find((p) => p.r);
  const main: AppTab[] = [];
  for (const [re, icon] of PRIORITY) for (const r of routes) if (re.test(r) && !main.some((t) => t.href === r)) main.push({ href: r, label: tabLabel(r), icon });
  // other top-level sections the AI made, in name order
  for (const r of routes) {
    if (r === "/" || r.split("/").length !== 2 || main.some((t) => t.href === r) || r === profile?.r) continue;
    main.push({ href: r, label: tabLabel(r), icon: "LayoutGrid" });
  }
  const room = 5 - tabs.length - (profile ? 1 : 0);
  tabs.push(...main.slice(0, Math.max(0, room)));
  if (profile?.r) tabs.push({ href: profile.r, label: tabLabel(profile.r) === "Me" ? "Profile" : tabLabel(profile.r), icon: profile.icon });
  return tabs;
}

export function appTabBarSource(tabs: readonly AppTab[]): string {
  const icons = [...new Set(tabs.map((t) => t.icon))].sort();
  const list = tabs.map((t) => `  { href: ${JSON.stringify(t.href)}, label: ${JSON.stringify(t.label)}, icon: ${t.icon} },`).join("\n");
  return `"use client";
// ${MARKER}. Written by code from the pages that exist (lib/app-mode.ts); it is written again when pages change, so do not edit it.
// The app's main navigation on every screen, except sign-in steps and admin pages.
import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
${icons.length ? `import { ${icons.join(", ")} } from "lucide-react";\n` : ""}
const TABS = [
${list}
];
const HIDDEN = /^\\/(admin|login|register|signup|sign-up|signin|sign-in|forgot-password|reset-password|verify)(\\/|$)/;

export default function ${APP_TABBAR}() {
  const pathname = usePathname() || "/";
  const show = TABS.length > 1 && !HIDDEN.test(pathname);
  useEffect(() => {
    // the install prompt (components/PwaRegister.tsx) sits above the tab bar
    document.documentElement.style.setProperty("--app-bottom", show ? "64px" : "0px");
  }, [show]);
  if (!show) return null;
  return (
    <>
      <div aria-hidden="true" style={{ height: "calc(64px + env(safe-area-inset-bottom))" }} />
      <nav
        aria-label="Main"
        style={{
          position: "fixed",
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 50,
          background: "rgb(var(--bc-surface, 255 255 255))",
          borderTop: "1px solid rgb(var(--bc-border, 226 232 240))",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <ul style={{ display: "flex", maxWidth: 640, margin: "0 auto", padding: 0, listStyle: "none" }}>
          {TABS.map((t) => {
            const active = t.href === "/" ? pathname === "/" : pathname === t.href || pathname.startsWith(t.href + "/");
            const Icon = t.icon;
            return (
              <li key={t.href} style={{ flex: 1 }}>
                <Link
                  href={t.href}
                  aria-current={active ? "page" : undefined}
                  style={{
                    minHeight: 64,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 2,
                    fontSize: 12,
                    fontWeight: active ? 600 : 400,
                    textDecoration: "none",
                    color: active ? "rgb(var(--bc-primary, 37 99 235))" : "rgb(var(--bc-muted-foreground, 71 85 105))",
                  }}
                >
                  <Icon size={22} aria-hidden="true" />
                  <span>{t.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
`;
}

/** Puts the tab bar into the root layout (before </body>, after the page). Unchanged when it is there or there is no </body>. */
export function withTabBar(layout: string): { content: string; added: boolean } {
  if (new RegExp(`\\b${APP_TABBAR}\\b`).test(layout) || !/<\/body>/.test(layout)) return { content: layout, added: false };
  const imp = `import ${APP_TABBAR} from "@/components/${APP_TABBAR}";\n`;
  const directive = layout.match(/^\s*(["'])use (client|server)\1;?[^\n]*\n/);
  const head = directive ? directive[0] + imp : imp;
  const rest = directive ? layout.slice(directive[0].length) : layout;
  const i = rest.lastIndexOf("</body>");
  return { content: head + rest.slice(0, i) + `<${APP_TABBAR} />\n` + rest.slice(i), added: true };
}

/** Writes (or rewrites) the tab bar of an App build's frontend from its pages. Idempotent. */
export function applyAppMode(frontend: string): string {
  const files: GenFile[] = parseFiles(frontend, "app/page.tsx");
  if (!files.length) return frontend;
  const source = appTabBarSource(appTabs(files));
  const i = files.findIndex((f) => f.path === APP_TABBAR_PATH);
  if (i >= 0) files[i] = { path: APP_TABBAR_PATH, content: source.trim() };
  else files.push({ path: APP_TABBAR_PATH, content: source.trim() });
  return serializeFiles(files);
}

// ------------------------------------------------------------------------------------------------------------- agent rules
export const APP_RULES_CONTRACT = `

APP MODE: this project is a MOBILE APP that people install on their phone's home screen, not a marketing website.
- Pages (section 7): "/" is the app's home screen. Plan 2 to 4 main user sections as short top-level pages (for example /orders, /bookings, /menu) and a /profile page (account details, sign out). They become the app's bottom tabs, so give them short one-word names.
- Leave out marketing-only pages (about, features, testimonials, pricing for the app itself). Keep /privacy and /terms if the idea needs them.`;

export const APP_RULES_FRONTEND = `

APP MODE: this project is a MOBILE APP (installed on the home screen, opens full screen), not a marketing website. Build app screens:
- A bottom tab bar (components/AppTabBar.tsx) is written by code from your pages and shown on every screen: do NOT write another bottom navigation, a hamburger menu or a desktop nav with many links. Keep the top bar compact: the screen title, a back button on inner screens (router.back()), and at most one action icon.
- "/" is the home screen: signed-in users see their own things first (recent items, quick actions); signed-out users see a short welcome (app name, one sentence, "Sign in" and "Create account" buttons), never a long landing page with marketing sections. No multi-column site footer.
- Screens are single-column cards and lists, full width on phones, centred with a max width (max-w-xl or max-w-2xl) on tablets and computers. Tap targets at least 44px, no hover-only controls, loading skeletons, the main action of a form easy to reach with a thumb.
- /profile shows the account details and a Sign out button.`;

// The API and database agents of an App build. Phones are on slow, flaky networks and people tap twice: these rules are the
// app's own, on top of every website rule. They never change the contract's shapes (paths, fields, response JSON), so the
// screens, the API and the schema that are written side by side still match.
export const APP_RULES_BACKEND = `

APP MODE: this backend serves a MOBILE APP (installed on the home screen, used on phone networks). On top of every rule above:
- Every response is JSON, errors included ({ "error": "..." }). A signed-out request to a protected route answers 401 JSON, never a redirect or an HTML page: the app's screens show the sign-in screen themselves.
- A create route (POST) must be safe against a double tap: before creating, look for the same user's record with the same main fields created in the last 10 seconds (createdAt), and if there is one return it with status 200 instead of creating a duplicate.
- List routes (GET) return the newest first (orderBy createdAt desc) and at most 50 items unless the contract says otherwise, so a phone never downloads a whole table.
- Responses with a user's own data send the header Cache-Control: no-store, so an installed app never shows stale or another session's data.`;

export const APP_RULES_DATABASE = `

APP MODE: the app's home screens list each user's newest things first. On top of every rule above:
- Every model that belongs to a user gets @@index([<its user id field>, createdAt]) (for example @@index([userId, createdAt])), next to its other indexes.
- Do not add fields, models or names the SRS does not have: the backend is written from the same SRS at the same time.`;
