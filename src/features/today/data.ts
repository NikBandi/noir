/** Today screen data hooks: calendar events over a range, 7-day focus history, the next alarm, a ticking clock. */
import { useEffect, useState } from "react";
import { addDays } from "date-fns";
import { db } from "../../lib/db";
import { startOfDayMs, toDateKey } from "../../lib/dates";
import { listEvents, onEventsChanged, type CalEvent } from "../calendar/events";
import { ALARMS_CHANGED, nextAlarm, type Alarm } from "../alarms/api";
import { FOCUS_MINUTES_SQL } from "../focus/FocusContext";

/** Re-render every `ms`, aligned to the wall clock so a minute display flips on the minute. */
export function useNow(ms: number): Date {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    let iv = 0;
    const first = window.setTimeout(() => {
      setT(new Date());
      iv = window.setInterval(() => setT(new Date()), ms);
    }, ms - (Date.now() % ms));
    // Timers are throttled or frozen while the window is hidden/minimized; catch up the moment it is shown again.
    const resync = () => { if (document.visibilityState === "visible") setT(new Date()); };
    document.addEventListener("visibilitychange", resync);
    window.addEventListener("focus", resync);
    return () => {
      window.clearTimeout(first); window.clearInterval(iv);
      document.removeEventListener("visibilitychange", resync);
      window.removeEventListener("focus", resync);
    };
  }, [ms]);
  return t;
}

/** Live events overlapping [fromMs, toMs). Reloads on any event change and on window focus. null while loading. */
export function useEventsRange(fromMs: number, toMs: number): CalEvent[] | null {
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const bump = () => setRev((r) => r + 1);
    const off = onEventsChanged(bump);
    window.addEventListener("focus", bump);
    return () => { off(); window.removeEventListener("focus", bump); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    listEvents(fromMs, toMs)
      .then((rows) => { if (!cancelled) setEvents(rows); })
      .catch((e) => { console.error(e); if (!cancelled) setEvents([]); });
    return () => { cancelled = true; };
  }, [fromMs, toMs, rev]);
  return events;
}

/** Events touching the local day `dateKey`. */
export function eventsOnDay(events: CalEvent[], day: Date): CalEvent[] {
  const start = startOfDayMs(day);
  const end = startOfDayMs(addDays(day, 1));
  return events.filter((e) => e.start_at < end && (e.end_at > start || e.start_at >= start));
}

export interface DayFocus { key: string; date: Date; minutes: number }

/**
 * Focus minutes per local day for the last 7 days (oldest first, today last). `rev` re-queries; so does the
 * date changing (`today`, a "YYYY-MM-DD" key), so the window rolls over at midnight.
 */
export function useFocusWeek(rev: unknown, today: string): DayFocus[] {
  const [days, setDays] = useState<DayFocus[]>(() => emptyWeek());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const week = emptyWeek();
      const from = startOfDayMs(week[0].date);
      // Same rule as FocusContext's daily stats (pauses excluded).
      const rows = await (await db()).select<{ started_at: number; minutes: number | null }[]>(
        `SELECT started_at, ${FOCUS_MINUTES_SQL} AS minutes FROM focus_sessions
         WHERE kind = 'focus' AND deleted_at IS NULL AND started_at >= $1`, [from]);
      const byKey = new Map(week.map((d) => [d.key, d]));
      for (const r of rows) {
        const d = byKey.get(toDateKey(new Date(Number(r.started_at))));
        if (d) d.minutes += Number(r.minutes ?? 0);
      }
      for (const d of week) d.minutes = Math.round(d.minutes);
      if (!cancelled) setDays(week);
    })().catch(console.error);
    return () => { cancelled = true; };
  }, [rev, today]);
  return days;
}

function emptyWeek(): DayFocus[] {
  const today = new Date();
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(today, i - 6);
    return { key: toDateKey(date), date, minutes: 0 };
  });
}

/** The next enabled alarm to ring. Re-checks when alarms change and every minute (`minuteKey`). */
export function useNextAlarm(minuteKey: number): { alarm: Alarm; at: number } | null {
  const [next, setNext] = useState<{ alarm: Alarm; at: number } | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const bump = () => setRev((r) => r + 1);
    window.addEventListener(ALARMS_CHANGED, bump);
    return () => window.removeEventListener(ALARMS_CHANGED, bump);
  }, []);
  useEffect(() => {
    let cancelled = false;
    nextAlarm().then((n) => { if (!cancelled) setNext(n); }).catch(console.error);
    return () => { cancelled = true; };
  }, [minuteKey, rev]);
  return next;
}

/** "in 9h 12m", "in 45m", "in 2d 3h". */
export function formatIn(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  if (d) return `in ${d}d${h ? ` ${h}h` : ""}`;
  if (h) return `in ${h}h${m ? ` ${m}m` : ""}`;
  return `in ${m}m`;
}

/** "1h 25m" / "45m" / "0m". */
export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

/** True when a keydown comes from a text field (shortcuts must not fire while typing). */
export function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}
