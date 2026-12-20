"use client";
// The notification bell for the navbar: unread count, a panel with the latest notifications, "Mark all as read".
// Shows nothing for visitors who are not signed in. Written by Build_Core, not by the AI.   <NotificationBell />
import { useCallback, useEffect, useRef, useState } from "react";

type Item = { id: string; type: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string };

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  return Math.floor(s / 86400) + " d ago";
};

export default function NotificationBell({ pollMs = 30000 }: { pollMs?: number }) {
  const [signedIn, setSignedIn] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/notifications", { credentials: "include", cache: "no-store" });
      if (r.status === 401) return setSignedIn(false);
      if (!r.ok) return;
      const d = await r.json();
      setSignedIn(true);
      setItems(Array.isArray(d?.notifications) ? d.notifications : []);
      setUnread(Number(d?.unread) || 0);
    } catch {
      /* offline or the Live Preview: keep what we have */
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);

  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  const markRead = async (body: { ids: string[] } | { all: true }) => {
    try {
      const r = await fetch("/api/notifications/read", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (r.ok) await load();
    } catch {
      /* ignore */
    }
  };

  if (!signedIn) return null;
  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={unread ? "Notifications, " + unread + " unread" : "Notifications"}
        aria-expanded={open}
        className="relative inline-flex h-10 w-10 items-center justify-center rounded-full hover:bg-black/5"
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        <span data-notification-count={unread} className={unread ? "absolute -right-0.5 -top-0.5 min-w-5 rounded-full bg-red-600 px-1 text-center text-xs font-bold leading-5 text-white" : "sr-only"}>
          {unread > 99 ? "99+" : unread}
        </span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" aria-hidden="true" onClick={close} />
          <div role="dialog" aria-modal="true" aria-label="Notifications" className="absolute right-0 z-50 mt-2 w-80 max-w-[90vw] rounded-xl border bg-white text-gray-900 shadow-xl">
            <div className="flex items-center justify-between border-b px-4 py-2">
              <p className="font-semibold">Notifications</p>
              <div className="flex items-center gap-1">
                {unread > 0 && (
                  <button type="button" onClick={() => markRead({ all: true })} className="rounded px-2 py-1 text-sm text-blue-700 hover:bg-blue-50">
                    Mark all as read
                  </button>
                )}
                <button type="button" onClick={close} aria-label="Close" data-close className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-black/5">
                  X
                </button>
              </div>
            </div>
            <ul className="max-h-96 overflow-y-auto">
              {items.length === 0 && <li className="px-4 py-6 text-center text-sm text-gray-500">No notifications yet.</li>}
              {items.map((n) => (
                <li key={n.id} className={"border-b px-4 py-3 last:border-0 " + (n.readAt ? "" : "bg-blue-50/60")}>
                  {n.link ? (
                    <a href={n.link} onClick={() => !n.readAt && markRead({ ids: [n.id] })} className="block">
                      <p className="text-sm font-medium">{n.title}</p>
                      {n.body && <p className="mt-0.5 text-sm text-gray-600">{n.body}</p>}
                    </a>
                  ) : (
                    <button type="button" onClick={() => !n.readAt && markRead({ ids: [n.id] })} className="block w-full text-left">
                      <p className="text-sm font-medium">{n.title}</p>
                      {n.body && <p className="mt-0.5 text-sm text-gray-600">{n.body}</p>}
                    </button>
                  )}
                  <p className="mt-1 text-xs text-gray-400">{ago(n.createdAt)}</p>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
