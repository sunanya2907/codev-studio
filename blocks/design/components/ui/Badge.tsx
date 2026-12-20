// Small status labels. Written by Build_Core, not by the AI.   <Badge tone="success">Paid</Badge>
import type { ReactNode } from "react";

const TONES = {
  neutral: "bg-muted text-foreground",
  primary: "bg-accent text-accent-foreground",
  success: "bg-success/10 text-success",
  danger: "bg-danger/10 text-danger",
  warning: "bg-amber-100 text-amber-900",
} as const;

export default function Badge({ tone = "neutral", className = "", children }: { tone?: keyof typeof TONES; className?: string; children: ReactNode }) {
  return <span className={"inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold " + TONES[tone] + " " + className}>{children}</span>;
}
