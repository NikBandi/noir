import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { toDateKey } from "../../lib/dates";

/** "Today", "Tomorrow", "Yesterday", "Mon 22", or "Mon 22 Jan" outside the current month. */
export function dueLabel(dateKey: string, today: string): string {
  const d = parseISO(dateKey);
  const diff = differenceInCalendarDays(d, parseISO(today));
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  const t = parseISO(today);
  if (d.getFullYear() !== t.getFullYear()) return format(d, "EEE d MMM yyyy");
  return format(d, d.getMonth() === t.getMonth() ? "EEE d" : "EEE d MMM");
}

export const isOverdue = (dateKey: string | null, done: boolean, today: string) => !done && !!dateKey && dateKey < today;

export const shiftKey = (today: string, days: number) => toDateKey(addDays(parseISO(today), days));
