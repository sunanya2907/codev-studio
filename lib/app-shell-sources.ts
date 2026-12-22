// The fixed app files of every generated site (see lib/app-shell.ts for what they are for). Plain strings, so the scaffold can use them
// in the browser as well. They read lib/app-brand.ts, which lib/project.ts writes for every build from the site's name and theme.
import type { GenFile } from "@/lib/files";
import { APP_BRAND_PATH, appBrand, appBrandSource, offlinePage } from "@/lib/app-shell";

const MANIFEST = `import type { MetadataRoute } from "next";
import { APP_BRAND } from "@/lib/app-brand";

// The web app manifest (served at /manifest.webmanifest): what Android and iPhone read to install this site as an app.
// Written by Build_Core; the name and colours come from lib/app-brand.ts.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: APP_BRAND.name,
    short_name: APP_BRAND.shortName,
    description: APP_BRAND.description || undefined,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: APP_BRAND.background,
    theme_color: APP_BRAND.background,
    icons: [
      { src: "/pwa-icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa-icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa-icon/maskable", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
`;

const APP_ICON = `import { ImageResponse } from "next/og";
import { APP_BRAND } from "@/lib/app-brand";

// The home-screen icon, drawn from the site's colours and initials (no image file to keep up to date).
// safe < 1 keeps the mark inside the circle that Android cuts out of "maskable" icons.
export function appIcon(px: number, safe = 1): ImageResponse {
  const letters: string = APP_BRAND.initials;
  const mark = Math.round(px * 0.62 * safe);
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: APP_BRAND.primary,
          color: APP_BRAND.onPrimary,
        }}
      >
        {letters ? (
          <div style={{ display: "flex", fontSize: Math.round(mark * (letters.length > 1 ? 0.62 : 0.8)), letterSpacing: -1 }}>{letters}</div>
        ) : (
          <div style={{ display: "flex", width: Math.round(mark * 0.5), height: Math.round(mark * 0.5), borderRadius: 9999, background: APP_BRAND.onPrimary }} />
        )}
      </div>
    ),
    { width: px, height: px }
  );
}
`;

const iconRoute = (px: number, safe: number, what: string) => `import { appIcon } from "@/lib/app-icon";

// ${what} (PNG, ${px}x${px}), listed in app/manifest.ts. Drawn once at build time.
export const dynamic = "force-static";

export function GET() {
  return appIcon(${px}, ${safe});
}
`;

const APPLE_ICON = `import { appIcon } from "@/lib/app-icon";

// The iPhone / iPad home-screen icon (Next.js adds the <link rel="apple-touch-icon"> by itself).
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return appIcon(180, 0.86);
}
`;

const FAVICON = `import { appIcon } from "@/lib/app-icon";

// The browser-tab icon (Next.js adds the <link rel="icon"> by itself).
export const size = { width: 64, height: 64 };
export const contentType = "image/png";

export default function Icon() {
  return appIcon(64);
}
`;

// Digital Asset Links: proves to Android that the Google Play app (a Trusted Web Activity, see MOBILE_APP.md) and this site have the
// same owner, so the app opens full screen without a browser bar. Off (404) until both settings are filled in on the host.
const ASSET_LINKS = `// Written by Build_Core. See MOBILE_APP.md, "Google Play".
export const dynamic = "force-dynamic";

const PACKAGE = /^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export function GET() {
  const pkg = (process.env.ANDROID_PACKAGE_NAME || "").trim();
  const prints = (process.env.ANDROID_SHA256_FINGERPRINTS || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => FINGERPRINT.test(s));
  if (!PACKAGE.test(pkg) || prints.length === 0) return new Response("Not found", { status: 404 });
  return Response.json(
    [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: prints } }],
    { headers: { "Cache-Control": "public, max-age=3600" } }
  );
}
`;

// Registers the service worker and offers "Install app": a button on Android (Chrome's own install dialog) and the two taps it takes
// on iPhone (Safari has no install dialog). Phones only, never on admin pages, never inside the installed app, and "Not now" is
// remembered for 30 days.
const PWA_REGISTER = `"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Share } from "lucide-react";
import { APP_BRAND } from "@/lib/app-brand";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const KEY = "app-install-dismissed";
const DAYS = 30;

function dismissedRecently(): boolean {
  try {
    const t = Number(localStorage.getItem(KEY));
    return t > 0 && Date.now() - t < DAYS * 86_400_000;
  } catch {
    return true;
  }
}

function remember() {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {}
}

export default function PwaRegister() {
  const pathname = usePathname() || "/";
  const [mode, setMode] = useState<"android" | "ios" | null>(null);
  const [event, setEvent] = useState<InstallEvent | null>(null);

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    // the colour of the phone's status bar (the layout may not set it)
    if (!document.querySelector('meta[name="theme-color"]')) {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = APP_BRAND.background;
      document.head.appendChild(meta);
    }
  }, []);

  useEffect(() => {
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const phone = window.matchMedia?.("(pointer: coarse)").matches;
    if (standalone || !phone || dismissedRecently()) return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvent(e as InstallEvent);
      setMode("android");
    };
    const onInstalled = () => {
      remember();
      setMode(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
    const safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    const timer = ios && safari ? setTimeout(() => setMode("ios"), 8000) : undefined;
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (!mode || pathname.startsWith("/admin")) return null;

  const close = () => {
    remember();
    setMode(null);
  };
  const install = async () => {
    if (!event) return;
    try {
      await event.prompt();
      await event.userChoice;
    } catch {}
    close();
  };

  const button = { minHeight: 44, padding: "0 16px", borderRadius: "var(--bc-radius, 10px)", fontSize: 15, cursor: "pointer" } as const;
  return (
    <div
      role="region"
      aria-label={"Install " + APP_BRAND.name}
      style={{
        position: "fixed",
        left: 12,
        right: 12,
        // above the bottom tab bar of an App build (components/AppTabBar.tsx sets --app-bottom)
        bottom: "calc(12px + var(--app-bottom, 0px) + env(safe-area-inset-bottom))",
        zIndex: 60,
        maxWidth: 440,
        margin: "0 auto",
        padding: 14,
        borderRadius: "var(--bc-radius, 12px)",
        background: "rgb(var(--bc-surface, 255 255 255))",
        color: "rgb(var(--bc-foreground, 15 23 42))",
        border: "1px solid rgb(var(--bc-border, 226 232 240))",
        boxShadow: "0 10px 30px rgba(0,0,0,.25)",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        fontFamily: "var(--bc-font-sans, system-ui, -apple-system, sans-serif)",
      }}
    >
      <p style={{ margin: 0, fontWeight: 600, fontSize: 16 }}>Install {APP_BRAND.name}</p>
      {mode === "android" ? (
        <p style={{ margin: 0, fontSize: 14, color: "rgb(var(--bc-muted-foreground, 71 85 105))" }}>Add it to your home screen. It opens like an app, full screen.</p>
      ) : (
        <p style={{ margin: 0, fontSize: 14, color: "rgb(var(--bc-muted-foreground, 71 85 105))" }}>
          Tap <Share aria-label="Share" size={16} style={{ display: "inline", verticalAlign: "-3px" }} /> Share at the bottom of Safari, then &quot;Add to Home Screen&quot;.
        </p>
      )}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" onClick={close} style={{ ...button, background: "transparent", color: "inherit", border: "1px solid rgb(var(--bc-border, 226 232 240))" }}>
          {mode === "android" ? "Not now" : "Got it"}
        </button>
        {mode === "android" && (
          <button type="button" onClick={install} style={{ ...button, border: 0, background: "rgb(var(--bc-primary, 37 99 235))", color: "rgb(var(--bc-primary-foreground, 255 255 255))" }}>
            Install
          </button>
        )}
      </div>
    </div>
  );
}
`;

export const MOBILE_APP_PATH = "MOBILE_APP.md";

export const MOBILE_APP_MD = (appName: string) => `# ${appName} as a phone app

This website is already an app. There are three ways to put it on phones, from easiest to most work.

## 1. Install from the browser (works now, free)

Deploy the site (it must be on https). Then:

- **Android (Chrome):** open the site; after a few seconds an "Install ${appName}" card appears. Tap Install. (Or Chrome menu,
  "Install app".)
- **iPhone / iPad (Safari):** open the site, tap Share, then "Add to Home Screen". The site shows these two steps itself.

The app gets its own home-screen icon (drawn from your colours and initials), opens full screen without the browser bar, and shows
a friendly page when there is no internet. Its name and colours come from \`lib/app-brand.ts\`, which Build_Core writes from your
site's name and theme.

## 2. Google Play (no Android Studio needed)

Google Play accepts websites like this one as a "Trusted Web Activity" (TWA). You need a Google Play developer account (a one-time
fee of $25, paid to Google).

1. Deploy the site and open it once on your phone to check it installs (step 1).
2. Go to https://www.pwabuilder.com, enter your site's address and choose **Package for stores, Android**. Pick a package ID such as
   \`com.yourcompany.${appName.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20) || "app"}\` (it can never change after you publish). Download the package: it
   contains the app file to upload (.aab), a signing key (keep it safe, you need it for every update) and a file named
   assetlinks.json.
3. In your host's settings (Vercel, Render ...) add two settings, using the values from that assetlinks.json:
   - \`ANDROID_PACKAGE_NAME\` = the package ID, e.g. com.yourcompany.app
   - \`ANDROID_SHA256_FINGERPRINTS\` = the SHA-256 fingerprint (AA:BB:...; several separated by commas). If you let Google Play sign
     the app (recommended), also add the fingerprint from Play Console, "App integrity".
   Redeploy, then open https://YOUR-SITE/.well-known/assetlinks.json: it must show your package ID. Until it does, the app shows a
   browser bar at the top.
4. In Play Console: create the app, upload the .aab, fill in the store listing, the data-safety form and a privacy policy URL, and
   send it for review.

Google can reject an app that only shows a website ("minimum functionality"): make sure the app is useful on its own (accounts,
orders, bookings ...) and looks right on a phone.

## 3. Apple App Store

PWABuilder also makes an iOS package, but building and sending it needs a Mac with Xcode and the Apple Developer Program ($99 a
year, paid to Apple). Apple often rejects apps that are "just a website" (guideline 4.2), so most sites should use step 1 on iPhone.

## Background location (tracking sites only)

An app that must track location with the screen off needs a native shell instead. See \`capacitor.config.json\`:

\`\`\`
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor-community/background-geolocation
npx cap add android
npx cap sync android
npx cap open android
\`\`\`

Set \`server.url\` in capacitor.config.json to your https address and \`appId\` to your own package ID first. In
android/app/src/main/AndroidManifest.xml add the location permissions (ACCESS_FINE_LOCATION, ACCESS_BACKGROUND_LOCATION,
FOREGROUND_SERVICE, FOREGROUND_SERVICE_LOCATION, POST_NOTIFICATIONS) and the plugin's service as described at
https://github.com/capacitor-community/background-geolocation. The generated /track page uses the plugin automatically inside the
app. Background location needs a Play Console "location permissions" declaration, a clear in-app notice and a privacy policy.

## Things to know before publishing

- Personal data, location and health data are regulated (India DPDP Act, GDPR, HIPAA and others). Get legal advice before real users.
- Health and medical apps need a privacy policy and a data-safety form, and must not give medical advice.
- Replace the drawn icon with your logo if you like: change \`lib/app-icon.tsx\` to draw an image instead.
`;

/** The app files of the scaffold. lib/app-brand.ts here is a default (indigo); lib/project.ts writes the build's own one over it. */
export function appShellScaffold(appName: string, description = ""): GenFile[] {
  const brand = appBrand(appName, "indigo", description);
  return [
    { path: APP_BRAND_PATH, content: appBrandSource(brand) },
    { path: "app/manifest.ts", content: MANIFEST },
    { path: "lib/app-icon.tsx", content: APP_ICON },
    { path: "app/pwa-icon/192/route.tsx", content: iconRoute(192, 1, "Home-screen icon") },
    { path: "app/pwa-icon/512/route.tsx", content: iconRoute(512, 1, "Home-screen and splash-screen icon") },
    { path: "app/pwa-icon/maskable/route.tsx", content: iconRoute(512, 0.72, "Android adaptive (maskable) icon") },
    { path: "app/apple-icon.tsx", content: APPLE_ICON },
    { path: "app/icon.tsx", content: FAVICON },
    { path: "app/.well-known/assetlinks.json/route.ts", content: ASSET_LINKS },
    { path: "components/PwaRegister.tsx", content: PWA_REGISTER },
    { path: "public/offline.html", content: offlinePage(brand) },
    { path: MOBILE_APP_PATH, content: MOBILE_APP_MD(appName || "My App") },
  ];
}
