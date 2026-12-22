"use client";
// The weekly opening hours, Monday first, today highlighted. Written by Build_Core.
//   <HoursTable hours={settings["business.hours"]} />
import { useEffect, useState } from "react";
import { DAYS, DEFAULT_TIME_ZONE, formatTime, localTime, parseHours, WEEK_ORDER, type WeekHours } from "@/lib/local-business";

type Props = { hours: string | WeekHours | null | undefined; timeZone?: string; className?: string; title?: string };

export default function HoursTable({ hours, timeZone = DEFAULT_TIME_ZONE, className, title = "Opening hours" }: Props) {
  const week = parseHours(hours);
  const [today, setToday] = useState(-1);
  useEffect(() => setToday(localTime(new Date(), timeZone).day), [timeZone]);
  if (week.length !== 7) return null;
  return (
    <div className={className ?? "rounded-xl border p-4"}>
      <h3 className="mb-2 text-base font-semibold">{title}</h3>
      <table className="w-full text-sm">
        <tbody>
          {WEEK_ORDER.map((d) => {
            const h = week[d];
            const isToday = d === today;
            return (
              <tr key={d} className={isToday ? "font-semibold" : undefined} aria-current={isToday ? "date" : undefined}>
                <th scope="row" className="py-1 pr-4 text-left font-normal">
                  {DAYS[d]}
                  {isToday ? " (today)" : ""}
                </th>
                <td className="py-1 text-right">{h.closed ? "Closed" : `${formatTime(h.open!)} – ${formatTime(h.close!)}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
