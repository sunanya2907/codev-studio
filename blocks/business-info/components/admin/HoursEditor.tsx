"use client";
// The weekly opening hours on /admin/content: one row per day with "Closed", opening and closing time. Written by Build_Core.
//   <HoursEditor value={form["business.hours"] ?? ""} onChange={(v) => setForm({ ...form, "business.hours": v })} />
// The value is the JSON text stored in the setting business.hours (lib/local-business.ts parseHours reads it).
import { DAYS, hoursText, parseHours, WEEK_ORDER, type DayHours } from "@/lib/local-business";

type Props = { value: string | null | undefined; onChange: (value: string) => void; label?: string };

const DEFAULT_DAY: DayHours = { open: "09:00", close: "21:00" };

export default function HoursEditor({ value, onChange, label = "Opening hours" }: Props) {
  const parsed = parseHours(value);
  const week: DayHours[] = parsed.length === 7 ? parsed : Array.from({ length: 7 }, () => ({ ...DEFAULT_DAY }));
  const set = (day: number, next: DayHours) => onChange(hoursText(week.map((d, i) => (i === day ? next : d))));
  const copyMonday = () => onChange(hoursText(week.map(() => ({ ...week[1] }))));
  return (
    <fieldset className="space-y-2 rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">{label}</legend>
      {parsed.length !== 7 && <p className="text-sm text-gray-600">Not set yet: these are suggestions. Change them and save.</p>}
      {WEEK_ORDER.map((d) => {
        const h = week[d];
        const id = "hours-" + d;
        return (
          <div key={d} className="flex flex-wrap items-center gap-3">
            <span className="w-28 text-sm font-medium">{DAYS[d]}</span>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!h.closed} onChange={(e) => set(d, e.target.checked ? { closed: true } : { ...DEFAULT_DAY })} />
              Closed
            </label>
            {!h.closed && (
              <>
                <label htmlFor={id + "-open"} className="sr-only">{DAYS[d]} opens</label>
                <input id={id + "-open"} type="time" value={h.open ?? ""} onChange={(e) => set(d, { ...h, open: e.target.value })} className="rounded border px-2 py-1 text-base" />
                <span aria-hidden="true">to</span>
                <label htmlFor={id + "-close"} className="sr-only">{DAYS[d]} closes</label>
                <input id={id + "-close"} type="time" value={h.close ?? ""} onChange={(e) => set(d, { ...h, close: e.target.value })} className="rounded border px-2 py-1 text-base" />
              </>
            )}
          </div>
        );
      })}
      <button type="button" onClick={copyMonday} className="text-sm font-medium underline">
        Use Monday&apos;s hours for every day
      </button>
    </fieldset>
  );
}
