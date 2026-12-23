// Loading, empty and skeleton states, so no list is ever a blank space. Written by Build_Core, not by the AI.
//   if (loading) return <Spinner label="Loading products" />;   if (!items.length) return <EmptyState title="No products yet" action={...} />;
import { createElement, isValidElement, type ElementType, type ReactNode } from "react";

const SPIN = { xs: "h-3 w-3", sm: "h-4 w-4", md: "h-5 w-5", lg: "h-8 w-8", xl: "h-10 w-10" } as const;

/** size ("sm" | "md" | "lg") and text (the same as label) are understood too. */
export function Spinner({ label, text, size = "md", className = "" }: { label?: string; text?: string; size?: keyof typeof SPIN | (string & {}) | number; className?: string }) {
  const spin = SPIN[(typeof size === "string" && size in SPIN ? size : "md") as keyof typeof SPIN];
  return (
    <div role="status" className={"flex items-center justify-center gap-3 py-10 text-muted-foreground " + className}>
      <span className={spin + " animate-spin rounded-full border-2 border-current border-t-transparent"} aria-hidden="true" />
      <span>{label ?? text ?? "Loading"}…</span>
    </div>
  );
}

/** description works like text, and an icon (a lucide icon or an element) is shown above the title. */
export function EmptyState({ title, text, description, action, icon, className = "" }: { title: ReactNode; text?: ReactNode; description?: ReactNode; action?: ReactNode; icon?: ElementType | ReactNode; className?: string }) {
  const body = text ?? description;
  const shown = !icon ? null : isValidElement(icon) ? icon : typeof icon === "function" || (typeof icon === "object" && icon !== null && "render" in icon) ? createElement(icon as ElementType, { className: "mx-auto mb-3 h-10 w-10 text-muted-foreground", "aria-hidden": true }) : null;
  return (
    <div className={"rounded-theme border border-dashed border-border px-6 py-12 text-center " + className}>
      {shown}
      <p className="font-heading text-lg font-semibold text-foreground">{title}</p>
      {body && <p className="mx-auto mt-1 max-w-md text-muted-foreground">{body}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <div className={"animate-pulse rounded-theme bg-muted " + className} aria-hidden="true" />;
}
