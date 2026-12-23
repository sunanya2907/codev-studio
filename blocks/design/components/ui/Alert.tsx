// Messages for the person: success, error, information. Errors are announced to screen readers. Written by Build_Core.
//   <Alert tone="error">{error}</Alert>   <Alert tone="success" title="Saved">Your changes are live.</Alert>
// Also understands variant="destructive" / "default" ..., an icon (a lucide icon or an element) and description, so a page
// written with other libraries' names still builds.
import { createElement, isValidElement, type ElementType, type ReactNode } from "react";

const TONES = {
  info: "border-border bg-surface text-foreground",
  success: "border-success/30 bg-success/10 text-success",
  error: "border-danger/30 bg-danger/10 text-danger",
  warning: "border-amber-300 bg-amber-50 text-amber-900",
} as const;
export type AlertTone = keyof typeof TONES;

const ALIASES: Record<string, AlertTone> = {
  default: "info", neutral: "info", primary: "info", secondary: "info", outline: "info",
  destructive: "error", danger: "error", failed: "error", red: "error",
  ok: "success", green: "success", done: "success",
  caution: "warning", pending: "warning", yellow: "warning", amber: "warning",
};
const alertTone = (v?: string): AlertTone => (!v ? "info" : v in TONES ? (v as AlertTone) : ALIASES[v.toLowerCase()] ?? "info");

type Props = { tone?: AlertTone | (string & {}); variant?: string; title?: ReactNode; description?: ReactNode; icon?: ElementType | ReactNode; className?: string; children?: ReactNode };

export default function Alert({ tone, variant, title, description, icon, className = "", children }: Props) {
  const t = alertTone(tone ?? variant);
  const body = children ?? description;
  const shown = !icon ? null : isValidElement(icon) ? icon : typeof icon === "function" || (typeof icon === "object" && icon !== null && "render" in icon) ? createElement(icon as ElementType, { className: "h-5 w-5 shrink-0", "aria-hidden": true }) : null;
  return (
    <div role={t === "error" ? "alert" : "status"} className={"flex gap-3 rounded-theme border px-4 py-3 text-sm " + TONES[t] + " " + className}>
      {shown}
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        {body && <div className={title ? "mt-1" : ""}>{body}</div>}
      </div>
    </div>
  );
}
