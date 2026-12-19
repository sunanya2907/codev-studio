// Secret scan of the generated project: finds keys, tokens and passwords that were written INTO the code (the AI sometimes copies a
// key it saw in the prompt, or invents a "working" one). Cheap, runs before the sandbox, and a hit sends the file to the Fixer
// ("read it from process.env") instead of shipping a leaked key to every visitor's browser.
// Found secrets are never repeated in full: events, logs and prompts only get a masked form.
import type { GenFile } from "@/lib/files";
import type { BuildError } from "@/lib/build/verify-types";

export type SecretFinding = {
  file: string;
  line: number;
  rule: string;
  severity: "critical" | "high" | "medium";
  /** First characters only, e.g. "AIza...". */
  masked: string;
  message: string;
};

type Rule = { id: string; label: string; severity: SecretFinding["severity"]; re: RegExp };

const RULES: Rule[] = [
  { id: "private-key", label: "a private key", severity: "critical", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: "aws-access-key", label: "an AWS access key", severity: "critical", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "google-api-key", label: "a Google API key", severity: "high", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "stripe-live", label: "a live Stripe key", severity: "critical", re: /\b[sr]k_live_[0-9A-Za-z]{16,}\b/ },
  { id: "stripe-test", label: "a Stripe test key", severity: "medium", re: /\b[sr]k_test_[0-9A-Za-z]{16,}\b/ },
  { id: "razorpay-live", label: "a live Razorpay key", severity: "critical", re: /\brzp_live_[0-9A-Za-z]{10,}\b/ },
  { id: "razorpay-test", label: "a Razorpay test key", severity: "medium", re: /\brzp_test_[0-9A-Za-z]{10,}\b/ },
  { id: "webhook-secret", label: "a webhook signing secret", severity: "high", re: /\bwhsec_[0-9A-Za-z]{20,}\b/ },
  { id: "github-token", label: "a GitHub token", severity: "high", re: /\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{40,})\b/ },
  { id: "slack-token", label: "a Slack token", severity: "high", re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { id: "ai-api-key", label: "an AI provider API key", severity: "high", re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { id: "jwt", label: "a signed JWT", severity: "high", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

/** postgres://user:password@host/db with a real-looking password and a remote host. */
const DB_URL = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/([^\s:@/'"`]+):([^\s@/'"`]{3,})@([^\s/'"`:?]+)/g;
/** const SECRET = "...", apiKey: "...", token = '...' */
const NAMED = /\b([A-Za-z0-9_]*(?:secret|api_?key|apikey|token|private_?key|passwd|password))\b["']?\s*[:=]\s*(["'`])([^"'`\s]{16,})\2/gi;

const PLACEHOLDER = /^(?:x{3,}|\*{3,}|\.{3,}|your[_-].*|change[_-]?me.*|example.*|sample.*|dummy.*|test(?:ing)?[_-]?.*|<.*>|\$\{.*\}|\{\{.*\}\}|process\.env.*|replace[_-].*|placeholder.*|secret|password|[A-Z_]{4,})$/i;
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|db|postgres|mysql|host\.docker\.internal)$/i;
const SKIP_FILE = /(?:^|\/)(?:\.env\.example|package-lock\.json)$|\.md$|\.test\.[jt]sx?$|\.spec\.[jt]sx?$|(?:^|\/)__tests__\//;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

const mask = (s: string) => (s.length <= 6 ? "***" : `${s.slice(0, 4)}...`);

/** `includeSkipped` also scans docs, tests and .env.example (used by the repository hygiene test, never by builds). */
export function scanSecrets(files: GenFile[], opts: { includeSkipped?: boolean } = {}): SecretFinding[] {
  const out: SecretFinding[] = [];
  for (const f of files) {
    if (!opts.includeSkipped && SKIP_FILE.test(f.path)) continue;
    const lines = f.content.split(/\r?\n/);
    lines.forEach((line, i) => {
      const at = (rule: string, label: string, severity: SecretFinding["severity"], secret: string) =>
        out.push({ file: f.path, line: i + 1, rule, severity, masked: mask(secret), message: `Hardcoded ${label} (${mask(secret)}) in the code. Read it from an environment variable (process.env.NAME) instead, and never put a real value in source files.` });

      for (const r of RULES) {
        const m = r.re.exec(line);
        if (m) at(r.id, r.label, r.severity, m[0]);
      }
      for (const m of line.matchAll(DB_URL)) {
        const [, , pass, host] = m;
        if (LOCAL_HOST.test(host) || PLACEHOLDER.test(pass) || /^\$|^\{/.test(pass)) continue;
        at("database-url", "database password", "high", pass);
      }
      for (const m of line.matchAll(NAMED)) {
        const value = m[3];
        if (PLACEHOLDER.test(value) || /^(?:https?:|\/|\.|@\/|[a-z-]+\.[a-z]{2,}\/)/i.test(value)) continue;
        if (/process\.env|import\.meta\.env/.test(line)) continue;
        if (entropy(value) < 3.2 || !/[A-Za-z]/.test(value) || !/[0-9]|[A-Z]/.test(value)) continue; // words and sentences are not secrets
        at("named-secret", `value of ${m[1]}`, "high", value);
      }
    });
  }
  // one finding per rule and line
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(`${x.file}:${x.line}:${x.rule}`) ? false : (seen.add(`${x.file}:${x.line}:${x.rule}`), true)));
}

/** Findings that must be fixed before delivery (test keys are reported, not blocking). */
export const blockingSecrets = (found: SecretFinding[]) => found.filter((f) => f.severity !== "medium");

/** The same findings as errors for the Fixer (already masked). */
export const secretsToErrors = (found: SecretFinding[]): BuildError[] => found.map((f) => ({ step: "secrets", file: f.file, line: f.line, code: f.rule, message: f.message, fixable: true }));
