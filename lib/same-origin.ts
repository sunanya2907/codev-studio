// For the few /api routes that proxy.ts lets through without its Sec-Fetch-Site check (see app/api/auth-clear).
/** The browser says the request came from our own pages (Sec-Fetch-Site), or the Origin is our own host. */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") || req.headers.get("host") || new URL(req.url).host);
  } catch {
    return false;
  }
}
