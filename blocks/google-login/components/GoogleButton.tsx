"use client";
// "Continue with Google" for the login and register pages. Hidden until the server says Google login is set up; shows a clear
// message when Google sent the person back with a problem. Written by Build_Core, not by the AI.
//   <GoogleButton next={nextFromQuery} />
import { useEffect, useState } from "react";

const MESSAGES: Record<string, string> = {
  google_cancelled: "Google sign-in was cancelled.",
  google_state: "That sign-in link expired. Please try again.",
  google_failed: "Google sign-in did not work. Please try again.",
  google_blocked: "This account cannot sign in. Please contact us.",
  google_other_account: "This email is already linked to a different Google account.",
  google_unavailable: "Google sign-in is not available right now.",
  google_busy: "Too many attempts. Please wait a little and try again.",
};

export default function GoogleButton({ next = "/dashboard", label = "Continue with Google" }: { next?: string; label?: string }) {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetch("/api/auth/google/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d) => live && setEnabled(d?.enabled === true))
      .catch(() => live && setEnabled(false));
    try {
      const code = new URL(window.location.href).searchParams.get("error") || "";
      if (MESSAGES[code] && live) setError(MESSAGES[code]);
    } catch {
      /* ignore */
    }
    return () => {
      live = false;
    };
  }, []);

  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
  return (
    <div className="space-y-2">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {enabled && (
        <a
          href={"/api/auth/google?next=" + encodeURIComponent(safeNext)}
          className="flex min-h-11 w-full items-center justify-center gap-3 rounded-lg border border-gray-300 bg-white px-4 py-2 text-base font-medium text-gray-800 hover:bg-gray-50"
        >
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.8 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.3 5.7c4.3-4 7-9.9 7-17.1z" />
            <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.8l7.8-6.1z" />
            <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.3-5.7c-2 1.4-4.7 2.3-8.6 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z" />
          </svg>
          {label}
        </a>
      )}
    </div>
  );
}
