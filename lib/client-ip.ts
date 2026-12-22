// The address a request really came from, for rate limits and the activity log. Hosts report it differently:
// - Vercel overwrites X-Forwarded-For with the visitor's address, so the FIRST entry is the visitor.
// - Google Cloud Run keeps whatever the visitor sent and appends the address it saw, so the visitor can fake the first entries:
//   the LAST entry is the visitor. Behind Google's load balancer the balancer appends its own address after it, so the visitor is
//   the second-last entry.
// CLIENT_IP_HOPS says how many trusted entries sit at the right end: 0 = Cloud Run alone, 1 = Cloud Run behind the load balancer.
// Unset: 0 on Cloud Run (K_SERVICE is set there), otherwise the first entry (Vercel and your own computer).
// Pure (no Node APIs), so the proxy can use it too.

const IP = /^[0-9A-Fa-f:.]{2,45}$/;
const clean = (s: string | null | undefined) => {
  const v = String(s ?? "")
    .trim()
    .replace(/^\[|\](:\d+)?$/g, "") // [ipv6]:port
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1"); // ipv4:port
  return IP.test(v) ? v : "";
};

type Env = Record<string, string | undefined>;

/** How many trusted proxy entries are at the right end of X-Forwarded-For, or null for "take the first entry". */
export function trustedHops(env: Env = process.env): number | null {
  const raw = env.CLIENT_IP_HOPS?.trim();
  if (raw && /^\d{1,2}$/.test(raw)) return Number(raw);
  return env.K_SERVICE ? 0 : null;
}

/** The visitor's address ("unknown" when the request carries none that looks like an address). */
export function clientIpFrom(headers: Headers, env: Env = process.env): string {
  const list = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const hops = trustedHops(env);
  if (list.length) {
    const pick = hops === null ? list[0] : list[Math.max(0, list.length - 1 - hops)];
    const ip = clean(pick);
    if (ip) return ip;
  }
  // x-real-ip is only set by hosts that overwrite it (never by Google Cloud): there a visitor wrote it, so it is not used
  return hops === null ? clean(headers.get("x-real-ip")) || "unknown" : "unknown";
}
