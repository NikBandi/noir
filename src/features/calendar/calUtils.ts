/** Pure date/layout helpers for the calendar views. */
import {
  addDays, addMonths, addWeeks, format, isSameMonth, isSameYear, startOfDay, startOfMonth, startOfWeek,
} from "date-fns";
import type { CalEvent } from "./events";

export type CalView = "day" | "week" | "month";
export const WEEK_STARTS_ON = 1 as const; // Monday
export const SNAP_MIN = 15;
export const HOUR_H = 48; // px per hour in the time grid
export const MIN_MS = 60_000;
export const DAY_MS = 86_400_000;

export interface Range { from: Date; to: Date; days: Date[] }

export function rangeFor(view: CalView, anchor: Date): Range {
  let from: Date;
  let n: number;
  if (view === "day") { from = startOfDay(anchor); n = 1; }
  else if (view === "week") { from = startOfWeek(anchor, { weekStartsOn: WEEK_STARTS_ON }); n = 7; }
  else { from = startOfWeek(startOfMonth(anchor), { weekStartsOn: WEEK_STARTS_ON }); n = 42; }
  const days = Array.from({ length: n }, (_, i) => addDays(from, i));
  return { from, to: addDays(from, n), days };
}

/** The mini-month always shows a 6-week grid. */
export const monthGrid = (month: Date) => rangeFor("month", month);

export function step(view: CalView, anchor: Date, dir: 1 | -1): Date {
  if (view === "day") return addDays(anchor, dir);
  if (view === "week") return addWeeks(anchor, dir);
  return addMonths(startOfMonth(anchor), dir);
}

export function rangeTitle(view: CalView, anchor: Date, today = new Date()): string {
  if (view === "month") return format(anchor, "MMMM yyyy");
  if (view === "day") return format(anchor, isSameYear(anchor, today) ? "EEEE, MMM d" : "EEEE, MMM d, yyyy");
  const { from } = rangeFor("week", anchor);
  const last = addDays(from, 6);
  const yr = isSameYear(from, today) && isSameYear(last, today) ? "" : `, ${format(last, "yyyy")}`;
  if (isSameMonth(from, last)) return `${format(from, "MMM d")} – ${format(last, "d")}${yr}`;
  return `${format(from, "MMM d")} – ${format(last, "MMM d")}${yr}`;
}

/** Local date at `minutes` past midnight of `day` (DST-safe). */
export const atMinutes = (day: Date, minutes: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).getTime();

export const minutesOfDay = (ms: number) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };

export const snap = (min: number, mode: "round" | "floor" | "ceil" = "round") =>
  Math[mode](min / SNAP_MIN) * SNAP_MIN;

/** Next half hour from now (for the N shortcut). */
export function nextHalfHour(from = new Date()): number {
  const d = new Date(from);
  d.setSeconds(0, 0);
  const m = d.getMinutes();
  d.setMinutes(m < 30 ? 30 : 60);
  return d.getTime();
}

export function fmtTime(ms: number): string {
  const d = new Date(ms);
  return format(d, d.getMinutes() === 0 ? "h a" : "h:mm a");
}
export const fmtRange = (a: number, b: number) => `${fmtTime(a)} – ${fmtTime(b)}`;
export const fmtHour = (h: number) => (h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`);

/** Does [start, end) touch day `d`? Zero-length events count on their start day. */
export function onDay(ev: Pick<CalEvent, "start_at" | "end_at">, d: Date): boolean {
  const a = startOfDay(d).getTime();
  const b = addDays(d, 1).setHours(0, 0, 0, 0);
  return ev.start_at < b && (ev.end_at > a || ev.start_at >= a);
}

/** Timed events, not all-day. Events of 24h+ show in the all-day row. */
export const isAllDayish = (ev: CalEvent) => ev.all_day || ev.end_at - ev.start_at >= DAY_MS;

export interface Placed<T> { item: T; top: number; bottom: number; col: number; cols: number }

/**
 * Side-by-side layout for overlapping intervals (minutes within one day).
 * Clusters of transitively-overlapping items share a column count; each item takes the first free column.
 */
export function layoutDay<T>(items: { item: T; top: number; bottom: number }[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  const out: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => { for (const p of cluster) p.cols = colEnds.length; cluster = []; colEnds = []; };
  for (const it of sorted) {
    const bottom = Math.max(it.bottom, it.top + SNAP_MIN); // give tiny events room
    if (it.top >= clusterEnd) { flush(); clusterEnd = -Infinity; }
    let col = colEnds.findIndex((end) => end <= it.top);
    if (col < 0) { col = colEnds.length; colEnds.push(bottom); } else colEnds[col] = bottom;
    const p: Placed<T> = { item: it.item, top: it.top, bottom: it.bottom, col, cols: 1 };
    cluster.push(p);
    out.push(p);
    clusterEnd = Math.max(clusterEnd, bottom);
  }
  flush();
  return out;
}
