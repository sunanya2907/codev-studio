// Loading, empty and skeleton states, so no list is ever a blank space. Written by Build_Core, not by the AI.
//   if (loading) return <Spinner label="Loading products" />;   if (!items.length) return <EmptyState title="No products yet" action={...} />;
import type { ReactNode } from "react";

export function Spinner({ label = "Loading", className = "" }: { label?: string; className?: string }) {
  return (
    <div role="status" className={"flex items-center justify-center gap-3 py-10 text-muted-foreground " + className}>
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
      <span>{label}…</span>
    </div>
  );
}

export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="rounded-theme border border-dashed border-border px-6 py-12 text-center">
      <p className="font-heading text-lg font-semibold text-foreground">{title}</p>
      {text && <p className="mx-auto mt-1 max-w-md text-muted-foreground">{text}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <div className={"animate-pulse rounded-theme bg-muted " + className} aria-hidden="true" />;
}
