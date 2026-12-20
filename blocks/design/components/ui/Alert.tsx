// Messages for the person: success, error, information. Errors are announced to screen readers. Written by Build_Core.
//   <Alert tone="error">{error}</Alert>
import type { ReactNode } from "react";

const TONES = {
  info: "border-border bg-surface text-foreground",
  success: "border-success/30 bg-success/10 text-success",
  error: "border-danger/30 bg-danger/10 text-danger",
  warning: "border-amber-300 bg-amber-50 text-amber-900",
} as const;

export default function Alert({ tone = "info", title, className = "", children }: { tone?: keyof typeof TONES; title?: string; className?: string; children?: ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : "status"} className={"rounded-theme border px-4 py-3 text-sm " + TONES[tone] + " " + className}>
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={title ? "mt-1" : ""}>{children}</div>}
    </div>
  );
}
