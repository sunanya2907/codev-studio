// Minimal Google Cloud authentication for a service account, without any Google library: sign a JWT with the account's private
// key (RS256) and exchange it for an access token. Only node:crypto is used.
import { createSign } from "node:crypto";

export type ServiceAccount = { client_email: string; private_key: string; project_id?: string; token_uri?: string };

/** The key file's JSON, either as plain JSON or base64 encoded (easier to put in a single-line environment variable). */
export function parseServiceAccount(raw: string): ServiceAccount {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw.trim(), "base64").toString("utf8");
  let json: Partial<ServiceAccount>;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("GCP_SERVICE_ACCOUNT_JSON is neither JSON nor base64 encoded JSON.");
  }
  if (!json.client_email || !json.private_key) throw new Error("GCP_SERVICE_ACCOUNT_JSON has no client_email / private_key.");
  return { client_email: json.client_email, private_key: json.private_key, project_id: json.project_id, token_uri: json.token_uri };
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signJwt(sa: ServiceAccount, scope: string, nowSec: number): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope, aud: sa.token_uri || "https://oauth2.googleapis.com/token", iat: nowSec, exp: nowSec + 3600 }));
  const data = `${header}.${claims}`;
  const signature = createSign("RSA-SHA256").update(data).sign(sa.private_key);
  return `${data}.${b64url(signature)}`;
}

export type GcpAuth = { getToken(): Promise<string> };

export function createGcpAuth(sa: ServiceAccount, opts: { fetch?: typeof fetch; now?: () => number; scope?: string } = {}): GcpAuth {
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = opts.now ?? Date.now;
  const scope = opts.scope ?? "https://www.googleapis.com/auth/cloud-platform";
  let cached: { token: string; until: number } | null = null;
  let inflight: Promise<string> | null = null;

  return {
    async getToken() {
      if (cached && cached.until > now()) return cached.token;
      inflight ??= (async () => {
        const assertion = signJwt(sa, scope, Math.floor(now() / 1000));
        const res = await doFetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
        });
        const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
        if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed (HTTP ${res.status}): ${body.error_description || body.error || "no token"}`);
        cached = { token: body.access_token, until: now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 }; // refresh 2 minutes early
        return body.access_token;
      })().finally(() => (inflight = null));
      return inflight;
    },
  };
}
