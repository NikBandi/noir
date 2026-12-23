/** Pure Focus Insights math (no React, no DB) so it can be unit-tested: range buckets, totals, streak, averages. */
import { format } from "date-fns";
import { startOfDayMs, toDateKey } from "../../lib/dates.ts";

export interface SessionRow {
  id: string;
  planned_min: number;
  started_at: number;
  ended_at: number | null;
  active_ms: number | null;
  completed: number;
  todo_title: string | null;
  subject_name: string | null;
  kind?: string;
  blocker_mode?: string;
}

export type InsightsRange = "week" | "months" | "years";

interface Bucket {
  key: string;
  label: string;
  fullLabel: string;
  start: number;
  end: number;
  minutes: number;
  sessions: number;
  isCurrent: boolean;
}

interface SubjectStat {
  name: string;
  minutes: number;
  sessions: number;
}

interface InsightsData {
  spanLabel: string;
  spanMinutes: number;
  spanCompleted: number;
  spanTotal: number;
  streakDays: number;
  avgDailyMin: number;
  buckets: Bucket[];
  subjects: SubjectStat[];
  recent: SessionRow[];
  hasAny: boolean;
}

export function sessionMinutes(r: SessionRow): number {
  const ms = r.active_ms != null
    ? Math.max(0, Number(r.active_ms))
    : r.ended_at != null
      ? Math.max(0, Number(r.ended_at) - Number(r.started_at))
      : 0;
  return ms / 60_000;
}

export function formatDuration(mins: number): string {
  const rounded = Math.round(mins);
  if (rounded < 60) return `${rounded}m`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Monday 00:00 of the week `weekOffset` weeks before the one containing `now` (0 = this week). */
export function weekStart(now: Date, weekOffset = 0): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) - 7 * weekOffset);
}

/** Chart buckets oldest -> newest: one week Mon..Sun (paged by weekOffset), 12 months or 5 years, ending now. */
export function bucketsFor(range: InsightsRange, now: Date, weekOffset = 0): Bucket[] {
  const out: Bucket[] = [];
  const y = now.getFullYear(), mo = now.getMonth();
  const todayKey = toDateKey(now);
  const push = (from: Date, to: Date, label: string, fullLabel: string, isCurrent: boolean) =>
    out.push({ key: `${range}-${from.getTime()}`, label, fullLabel, start: from.getTime(), end: to.getTime(), minutes: 0, sessions: 0, isCurrent });
  if (range === "week") {
    const mon = weekStart(now, weekOffset);
    for (let i = 0; i < 7; i++) {
      const from = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
      push(from, to, format(from, "EEE"), format(from, "EEEE, MMM d"), toDateKey(from) === todayKey);
    }
  } else if (range === "months") {
    for (let i = 11; i >= 0; i--) {
      const from = new Date(y, mo - i, 1), to = new Date(y, mo - i + 1, 1);
      push(from, to, format(from, "MMMMM"), format(from, "MMMM yyyy"), i === 0);
    }
  } else {
    for (let i = 4; i >= 0; i--) {
      const from = new Date(y - i, 0, 1), to = new Date(y - i + 1, 0, 1);
      push(from, to, format(from, "yyyy"), format(from, "yyyy"), i === 0);
    }
  }
  return out;
}

/** "Dec 21 – 27, 2026", "Dec 28, 2026 – Jan 3, 2027". */
export function weekLabel(now: Date, weekOffset = 0): string {
  const a = weekStart(now, weekOffset);
  const b = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 6);
  if (a.getFullYear() !== b.getFullYear()) return `${format(a, "MMM d, yyyy")} – ${format(b, "MMM d, yyyy")}`;
  if (a.getMonth() !== b.getMonth()) return `${format(a, "MMM d")} – ${format(b, "MMM d, yyyy")}`;
  return `${format(a, "MMM d")} – ${format(b, "d, yyyy")}`;
}

const SPAN_LABEL: Record<InsightsRange, string> = { week: "This week", months: "Last 12 months", years: "Last 5 years" };

export function computeInsights(rows: SessionRow[], range: InsightsRange, now = new Date(), weekOffset = 0): InsightsData {
  const buckets = bucketsFor(range, now, weekOffset);
  const spanStart = buckets[0].start;
  const spanEnd = buckets[buckets.length - 1].end;

  let spanMinutes = 0, spanCompleted = 0, spanTotal = 0;
  const completedDayKeys = new Set<string>();
  const subjectMap = new Map<string, SubjectStat>();

  for (const r of rows) {
    const mins = sessionMinutes(r);
    const at = Number(r.started_at);
    const isCompleted = Number(r.completed) === 1;
    if (isCompleted && mins >= 1) completedDayKeys.add(toDateKey(new Date(at)));
    if (at < spanStart || at >= spanEnd) continue;

    spanTotal += 1;
    spanMinutes += mins;
    if (isCompleted) spanCompleted += 1;

    const b = buckets.find((x) => at >= x.start && at < x.end);
    if (b) { b.minutes += mins; if (isCompleted) b.sessions += 1; }

    const subj = r.subject_name?.trim() || "Unassigned";
    const cur = subjectMap.get(subj) ?? { name: subj, minutes: 0, sessions: 0 };
    cur.minutes += mins;
    if (isCompleted) cur.sessions += 1;
    subjectMap.set(subj, cur);
  }

  // Current streak: consecutive days ending today (or yesterday if today has none yet). Independent of the range.
  let streakDays = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!completedDayKeys.has(toDateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (completedDayKeys.has(toDateKey(cursor))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  // Daily average over the days that have actually passed in the span (not the unfinished future of this week/month).
  const spanDays = Math.max(1, Math.round((Math.min(spanEnd, startOfDayMs(now) + 86_400_000) - spanStart) / 86_400_000));

  return {
    spanLabel: range === "week" && weekOffset > 0 ? "That week" : SPAN_LABEL[range],
    spanMinutes,
    spanCompleted,
    spanTotal,
    streakDays,
    avgDailyMin: spanMinutes / spanDays,
    buckets,
    subjects: Array.from(subjectMap.values()).filter((x) => x.minutes >= 0.5).sort((a, b) => b.minutes - a.minutes).slice(0, 6),
    recent: rows.slice(0, 20),
    hasAny: rows.length > 0,
  };
}


export interface DayBlock {
  id: string;
  kind: "focus" | "short" | "long";
  title: string;
  subject: string | null;
  start: number;
  end: number;
  minutes: number;
  completed: boolean;
  blocker: "off" | "soft" | "strict";
  /** Position in the 24h column, as fractions of the day (0 = midnight, 1 = next midnight). */
  top: number;
  height: number;
}

export interface DaySummary {
  blocks: DayBlock[];
  focusMinutes: number;
  focusSessions: number;
  breakMinutes: number;
  first: number | null;
}

/** Lay one day's sessions (focus and breaks) on a 24h column; sessions crossing midnight are clipped to the day. */
export function dayTimeline(rows: SessionRow[], dayStart: Date): DaySummary {
  const from = dayStart.getTime();
  const to = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1).getTime();
  const span = to - from; // 23h or 25h on daylight-saving days
  const blocks: DayBlock[] = [];
  let focusMinutes = 0, focusSessions = 0, breakMinutes = 0;
  for (const r of rows) {
    const start = Number(r.started_at);
    const end = r.ended_at != null ? Number(r.ended_at) : start + sessionMinutes(r) * 60_000;
    if (end <= from || start >= to) continue;
    const a = Math.max(start, from), b = Math.min(end, to);
    const kind = r.kind === "short" || r.kind === "long" ? r.kind : "focus";
    const mins = sessionMinutes(r);
    const blocker = r.blocker_mode === "soft" || r.blocker_mode === "strict" ? r.blocker_mode : "off";
    blocks.push({
      id: r.id, kind, title: kind === "focus" ? (r.todo_title || "Free focus") : (kind === "short" ? "Short break" : "Long break"),
      subject: r.subject_name, start, end, minutes: mins, completed: Number(r.completed) === 1, blocker,
      top: (a - from) / span, height: (b - a) / span,
    });
    if (kind === "focus") { focusMinutes += mins; focusSessions += 1; } else breakMinutes += mins;
  }
  blocks.sort((x, y) => x.start - y.start);
  return { blocks, focusMinutes, focusSessions, breakMinutes, first: blocks.find((b) => b.kind === "focus")?.start ?? blocks[0]?.start ?? null };
}
