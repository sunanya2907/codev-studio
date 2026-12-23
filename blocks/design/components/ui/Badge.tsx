// Small status labels. Written by Build_Core, not by the AI.   <Badge tone="success">Paid</Badge>
// Also understands the names other component libraries use (variant="destructive", "secondary", "outline" ...), so a page written
// with those still builds: AI-written pages often use them.
import type { ReactNode } from "react";

const TONES = {
  neutral: "bg-muted text-foreground",
  primary: "bg-accent text-accent-foreground",
  success: "bg-success/10 text-success",
  danger: "bg-danger/10 text-danger",
  warning: "bg-amber-100 text-amber-900",
} as const;
export type BadgeTone = keyof typeof TONES;

const ALIASES: Record<string, BadgeTone> = {
  default: "primary", info: "primary", accent: "primary", blue: "primary",
  secondary: "neutral", outline: "neutral", muted: "neutral", gray: "neutral", grey: "neutral",
  ok: "success", green: "success", paid: "success", done: "success", completed: "success", delivered: "success", active: "success",
  destructive: "danger", error: "danger", red: "danger", failed: "danger", cancelled: "danger", canceled: "danger",
  pending: "warning", yellow: "warning", amber: "warning", orange: "warning", caution: "warning",
};
export const badgeTone = (v?: string): BadgeTone => (!v ? "neutral" : v in TONES ? (v as BadgeTone) : ALIASES[v.toLowerCase()] ?? "neutral");

export default function Badge({ tone, variant, className = "", children }: { tone?: BadgeTone | (string & {}); variant?: string; className?: string; children?: ReactNode }) {
  return <span className={"inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold " + TONES[badgeTone(tone ?? variant)] + " " + className}>{children}</span>;
}
