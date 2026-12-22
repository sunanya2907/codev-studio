// Request body size limits for the studio's /api routes. Two layers:
//  1. proxy.ts rejects a request whose Content-Length is over the route's limit (413) before any route code runs;
//  2. the routes read bodies through readJsonBody / readTextBody, which stop reading once the limit is passed, so a
//     request sent without a Content-Length (chunked) cannot get around the first layer.
// Kept free of Node-only APIs so proxy.ts can import it.

export const DEFAULT_BODY_LIMIT = 64 * 1024;

/** Longest prefix wins. Sizes are bytes; each is the largest real request the route takes, with headroom. */
const LIMITS: [prefix: string, bytes: number][] = [
  ["/api/orchestrate", 2_500_000], // a customization sends the current code (up to 600 000 characters, some multi-byte)
  ["/api/orchestrate/flow", DEFAULT_BODY_LIMIT],
  ["/api/orchestrate/qa", DEFAULT_BODY_LIMIT],
  ["/api/orchestrate/complete", DEFAULT_BODY_LIMIT],
  ["/api/github/push", 4_500_000], // every file of a site (3.5 million characters); Vercel's own cap is ~4.5 MB
  ["/api/stripe/webhook", 512 * 1024],
  ["/api/razorpay/webhook", 512 * 1024],
  ["/api/benchmark", 1_000_000], // one run: 50 builds with their numbers
];

export function bodyLimitFor(pathname: string): number {
  let best: [string, number] | null = null;
  for (const l of LIMITS) {
    if ((pathname === l[0] || pathname.startsWith(l[0] + "/")) && (!best || l[0].length > best[0].length)) best = l;
  }
  return best ? best[1] : DEFAULT_BODY_LIMIT;
}

export class BodyTooLargeError extends Error {
  status = 413;
  constructor(public limit: number) {
    super(`The request is too large (limit ${limit} bytes).`);
  }
}

/** True when the request says it is larger than `limit` (proxy.ts). */
export function declaredTooLarge(headers: Headers, limit: number): boolean {
  const len = Number(headers.get("content-length") || 0);
  return Number.isFinite(len) && len > limit;
}

/** Reads the body as text, stopping (BodyTooLargeError) once more than `limit` bytes have arrived. */
export async function readTextBody(req: Request, limit = bodyLimitFor(pathOf(req))): Promise<string> {
  if (declaredTooLarge(req.headers, limit)) throw new BodyTooLargeError(limit);
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError(limit);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Like req.json() (and typed like it), with the route's size limit: throws BodyTooLargeError or SyntaxError. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonBody(req: Request, limit?: number): Promise<any> {
  return JSON.parse(await readTextBody(req, limit));
}

function pathOf(req: Request): string {
  try {
    return new URL(req.url).pathname;
  } catch {
    return "";
  }
}
