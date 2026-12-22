// Takes secrets and personal data out of text before it is stored or shown: error logs (/admin/debug), the AI call log, and the
// code sent to the debugging agent. Covers the keys people paste into the studio (GitHub, hosts, databases) and the studio's own.
// Pure, no imports: lib/debug-agent.ts and lib/activity.ts both use it. Tested in tests/security-5d.test.ts.
const RULES: [RegExp, string][] = [
  // whole private keys (service account JSON, PEM files)
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted-private-key]"],
  // URLs with a password: postgresql://user:pass@host, mongodb+srv://..., redis://...
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@[^\s'"]+/gi, "[redacted-url]"],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-jwt]"],
  // payment providers
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}/g, "[redacted-key]"],
  [/\b(whsec|rzp_live|rzp_test)_[A-Za-z0-9]{6,}/g, "[redacted-key]"],
  // AI providers (OpenAI, Anthropic "sk-ant-", Google)
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted-key]"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "[redacted-key]"],
  // GitHub (classic, fine-grained, OAuth, app tokens)
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[redacted-key]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[redacted-key]"],
  // hosts and databases people deploy to: Neon, Render, Heroku, DigitalOcean, Vercel, Railway (when labelled), AWS
  [/\bnapi_[A-Za-z0-9]{16,}/g, "[redacted-key]"],
  [/\brnd_[A-Za-z0-9]{16,}/g, "[redacted-key]"],
  [/\bHRKU-[A-Za-z0-9_-]{16,}/g, "[redacted-key]"],
  [/\bdo[pro]_v1_[a-f0-9]{32,}/g, "[redacted-key]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted-key]"],
  // e-mail providers
  [/\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{8,}/g, "[redacted-key]"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, "[redacted-key]"],
  // Build_Core's own trial tokens
  [/\bbcg_[A-Za-z0-9]{16,}/g, "[redacted-key]"],
  [/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]"],
  [/Basic\s+[A-Za-z0-9+/=]{12,}/g, "Basic [redacted]"],
  // anything labelled as a secret: password=..., "token": "...", api_key: ...
  [/((?:pass(?:word)?|secret|token|api[_-]?key|authorization|cookie|private[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi, "$1[redacted]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
];

export function redact(text: string): string {
  let out = String(text ?? "");
  for (const [re, by] of RULES) out = out.replace(re, by);
  return out;
}
