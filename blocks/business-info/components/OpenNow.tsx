"use client";
// "Open now · closes 9:00 pm" / "Closed · opens tomorrow at 9:00 am", from the weekly hours. Written by Build_Core.
//   <OpenNow hours={settings["business.hours"]} />
// Shows nothing until the hours are set. It is worked out in the browser after the page loads (and every minute), so the
// server-rendered page and the visitor's clock never disagree.
import { useEffect, useState } from "react";
import { DEFAULT_TIME_ZONE, openStatus, parseHours, type OpenStatus, type WeekHours } from "@/lib/local-business";

type Props = { hours: string | WeekHours | null | undefined; timeZone?: string; className?: string };

export default function OpenNow({ hours, timeZone = DEFAULT_TIME_ZONE, className }: Props) {
  const [status, setStatus] = useState<OpenStatus | null>(null);
  const key = typeof hours === "string" ? hours : JSON.stringify(hours ?? null);
  useEffect(() => {
    const week = parseHours(hours);
    const update = () => setStatus(openStatus(week, new Date(), timeZone));
    update();
    const t = setInterval(update, 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, timeZone]);
  if (!status?.known) return null;
  return (
    <span
      role="status"
      className={
        className ??
        "inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium " + (status.open ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-700")
      }
    >
      <span aria-hidden="true" className={"h-2 w-2 rounded-full " + (status.open ? "bg-green-600" : "bg-gray-400")} />
      {status.label}
    </span>
  );
}
