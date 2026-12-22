// "Every website is also an app": the files that let a generated site install on Android and iPhone home screens (PWA) and be
// published on Google Play as a Trusted Web Activity. Pure functions only (no "server-only"): lib/project.ts, which runs in the
// browser too, calls them, so the ZIP, "Push to GitHub" and the build sandbox all get the same app files.
//
// The fixed files live in the scaffold (lib/scaffold.ts): app/manifest.ts, the icon routes, the service worker and the install prompt.
// They all read lib/app-brand.ts, which is written HERE for every build from the site's name and colour theme (app/theme.css), so
// the home-screen icon, splash screen and status bar match the site.
import type { GenFile } from "@/lib/files";
import { THEMES, type Rgb, type ThemeId } from "@/lib/design/themes";
import { THEME_PATH } from "@/lib/design/catalog";

export const APP_BRAND_PATH = "lib/app-brand.ts";
export const OFFLINE_PATH = "public/offline.html";
export const LAYOUT_PATH = "app/layout.tsx";
export const INSTALL_COMPONENT = "PwaRegister";

/**
 * Paths the AI may never write: Next.js would refuse to build with two manifests or two icons, and the app files are ours.
 * (The exact scaffold paths are protected anyway; this also covers the other spellings: app/icon.png, public/manifest.json ...)
 */
export function isReservedAppPath(path: string): boolean {
  return (
    /^app\/(manifest|icon\d*|apple-icon\d*)\.[a-z]+$/.test(path) ||
    /^public\/(manifest\.(webmanifest|json)|sw\.js|offline\.html)$/.test(path) ||
    /^app\/pwa-icon\//.test(path) ||
    /^app\/\.well-known\/assetlinks\.json\//.test(path)
  );
}

export type AppBrand = {
  name: string;
  shortName: string;
  description: string;
  /** one or two letters for the icon (A-Z and 0-9 only: the icon font has no other scripts); empty = a plain mark */
  initials: string;
  background: string;
  foreground: string;
  primary: string;
  onPrimary: string;
  dark: boolean;
};

const hex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");

/** The theme a project uses: the id in the first line of app/theme.css ("bc-theme: ocean"), else indigo (the scaffold's default). */
export function themeIdOf(files: readonly GenFile[]): ThemeId {
  const css = files.find((f) => f.path === THEME_PATH)?.content ?? "";
  const id = css.match(/bc-theme:\s*([a-z]+)/)?.[1] as ThemeId | undefined;
  return id && id in THEMES ? id : "indigo";
}

export function initialsOf(name: string): string {
  const words = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const s = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0];
  return s.toUpperCase();
}

/** A home-screen label: Android and iOS cut names after about 12 characters. */
export function shortNameOf(name: string): string {
  const n = name.trim() || "My App";
  if (n.length <= 12) return n;
  const first = n.split(/\s+/)[0];
  return first.length <= 12 ? first : n.slice(0, 12);
}

export function appBrand(appName: string, themeId: ThemeId, description = ""): AppBrand {
  const t = THEMES[themeId] ?? THEMES.indigo;
  const name = (appName || "My App").replace(/\s+/g, " ").trim().slice(0, 60) || "My App";
  return {
    name,
    shortName: shortNameOf(name),
    description: description.replace(/\s+/g, " ").trim().slice(0, 200),
    initials: initialsOf(name),
    background: hex(t.colors.background),
    foreground: hex(t.colors.foreground),
    primary: hex(t.colors.primary),
    onPrimary: hex(t.colors.primaryForeground),
    dark: t.dark,
  };
}

export function appBrandSource(b: AppBrand): string {
  return `// Written by Build_Core from this site's name and colour theme (app/theme.css). It is written again on every build:
// change the theme or the name, not this file. Used by the app manifest, the home-screen icons and the install prompt.
export const APP_BRAND = ${JSON.stringify(b, null, 2)} as const;
`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function offlinePage(b: AppBrand): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="${b.background}"><title>Offline | ${esc(b.name)}</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:${b.background};color:${b.foreground};font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center;padding:24px;box-sizing:border-box"><main><h1 style="font-size:22px;margin:0 0 8px">You are offline</h1><p style="margin:0 0 20px;opacity:.8">${esc(b.name)} needs the internet. Check your connection and try again.</p><button onclick="location.reload()" style="min-height:44px;padding:10px 20px;border-radius:10px;border:0;background:${b.primary};color:${b.onPrimary};font-size:16px">Try again</button></main></body></html>
`;
}

/**
 * Makes sure the site's layout shows the install prompt and registers the service worker. The scaffold's layout already does; a
 * layout written by the AI may not. Returns the layout unchanged when it already has it or has no </body> to put it before.
 */
export function withInstallPrompt(layout: string): { content: string; added: boolean } {
  if (new RegExp(`\\b${INSTALL_COMPONENT}\\b`).test(layout) || !/<\/body>/.test(layout)) return { content: layout, added: false };
  const imp = `import ${INSTALL_COMPONENT} from "@/components/${INSTALL_COMPONENT}";\n`;
  const directive = layout.match(/^\s*(["'])use (client|server)\1;?[^\n]*\n/);
  const head = directive ? directive[0] + imp : imp;
  const rest = directive ? layout.slice(directive[0].length) : layout;
  const i = rest.lastIndexOf("</body>");
  const body = rest.slice(0, i) + `<${INSTALL_COMPONENT} />\n` + rest.slice(i);
  return { content: head + body, added: true };
}

/** The app files that depend on the build: lib/app-brand.ts and the offline page, plus the layout with the install prompt. */
export function appShellFiles(files: readonly GenFile[], appName: string, description = ""): GenFile[] {
  const brand = appBrand(appName, themeIdOf(files), description);
  const out: GenFile[] = [
    { path: APP_BRAND_PATH, content: appBrandSource(brand) },
    { path: OFFLINE_PATH, content: offlinePage(brand) },
  ];
  const layout = files.find((f) => f.path === LAYOUT_PATH);
  if (layout) {
    const r = withInstallPrompt(layout.content);
    if (r.added) out.push({ path: LAYOUT_PATH, content: r.content });
  }
  return out;
}
