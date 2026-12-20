"use client";
// Dialog of the design system: closes with its X button, the Esc key and a click on the backdrop, locks the page scroll while open
// (and always unlocks it), moves focus into the dialog and back. Written by Build_Core, not by the AI.
//   <Modal open={open} onClose={() => setOpen(false)} title="Delete this product?"> ... </Modal>
import { useEffect, useId, useRef, type ReactNode } from "react";

type Props = { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; size?: "sm" | "md" | "lg" };
const WIDTH = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-3xl" };

export default function Modal({ open, onClose, title, children, footer, size = "md" }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    const first = panel.current?.querySelector<HTMLElement>("input, select, textarea, button:not([data-close]), a[href]");
    (first ?? panel.current)?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={() => close.current()} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={"relative flex max-h-[90dvh] w-full flex-col rounded-t-theme bg-background text-foreground shadow-xl outline-none sm:rounded-theme " + WIDTH[size]}
      >
        <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3">
          <h2 id={titleId} className="font-heading text-lg font-semibold">
            {title}
          </h2>
          <button type="button" onClick={() => close.current()} aria-label="Close" data-close className="inline-flex h-10 w-10 items-center justify-center rounded-theme text-xl hover:bg-muted">
            X
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}
