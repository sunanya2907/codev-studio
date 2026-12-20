// Hardening files that are added to EVERY exported / pushed project (see lib/scaffold.ts).
// Plain strings, so this file can be used from the editor (client) as well.
import type { GenFile } from "@/lib/files";

// Next.js 15 middleware of the generated site: security headers, CSRF guard and a first gate in front of private pages.
// (The real permission checks stay in the API routes; this is defence in depth.)
const MIDDLEWARE = `import { NextResponse, type NextRequest } from "next/server";

const COOKIE = "session"; // the name used by lib/session.ts
const PRIVATE_PAGES = ["/dashboard", "/profile", "/settings"];
const isDev = process.env.NODE_ENV !== "production";

function csp() {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://checkout.razorpay.com" + (isDev ? " 'unsafe-eval'" : ""),
    "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com" + (isDev ? " ws: wss:" : ""),
    // Razorpay's payment window, and the maps of components/PlaceMap.tsx (OpenStreetMap, Google Maps embed). Nothing else may be framed.
    "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://www.openstreetmap.org https://www.google.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function harden(res: NextResponse) {
  res.headers.set("Content-Security-Policy", csp());
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (!isDev) res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  return res;
}

function sameSite(req: NextRequest) {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const hasSession = !!req.cookies.get(COOKIE)?.value;

  // CSRF: a browser request that changes data must come from this same site (payment webhooks are exempt).
  if (isApi && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !/^\\/api\\/(webhooks?|stripe|razorpay)(\\/|$)/.test(pathname) && !sameSite(req)) {
    return harden(NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 }));
  }
  // Request size: an oversized JSON body can exhaust memory while it is parsed and validated (a known denial-of-service against
  // zod 3 and most body parsers). Uploads get a larger limit, everything else 1 MB. Webhooks are exempt (their senders sign them).
  if (isApi && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !/^\\/api\\/(webhooks?|stripe|razorpay)(\\/|$)/.test(pathname)) {
    const limit = /^\\/api\\/(uploads?|files?)(\\/|$)/.test(pathname) ? 8_000_000 : 1_000_000;
    const length = Number(req.headers.get("content-length") || 0);
    if (length > limit) return harden(NextResponse.json({ error: "The request is too large." }, { status: 413 }));
    if (!req.headers.get("content-length") && (req.headers.get("transfer-encoding") || "").includes("chunked")) {
      return harden(NextResponse.json({ error: "Please send the request with a Content-Length." }, { status: 411 }));
    }
  }
  if (pathname.startsWith("/api/admin/") && !hasSession) {
    return harden(NextResponse.json({ error: "Please sign in." }, { status: 401 }));
  }
  if (!isApi && !hasSession) {
    if (pathname.startsWith("/admin") && pathname !== "/admin/login") {
      return harden(NextResponse.redirect(new URL("/admin/login", req.url)));
    }
    if (PRIVATE_PAGES.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
      const url = new URL("/login", req.url);
      url.searchParams.set("next", pathname);
      return harden(NextResponse.redirect(url));
    }
  }
  return harden(NextResponse.next());
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|icon.svg|offline.html).*)"],
};
`;

export function secureScaffoldFiles(): GenFile[] {
  return [{ path: "middleware.ts", content: MIDDLEWARE }];
}
