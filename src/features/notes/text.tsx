/** Display helpers for the note list: relative dates, snippets, search highlighting. */
import type { ReactNode } from "react";
import { differenceInMinutes, format, isSameYear, isToday, isYesterday } from "date-fns";

export function relativeDate(t: number): string {
  const d = new Date(t);
  const mins = differenceInMinutes(Date.now(), d);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  if (isToday(d)) return format(d, "h:mm a");
  if (isYesterday(d)) return "Yesterday";
  if (isSameYear(d, Date.now())) return format(d, "MMM d");
  return format(d, "MMM d, yyyy");
}

/** Up to ~180 chars of body text; with a query, a window around the first match. */
export function snippet(plain: string, query: string): string {
  const flat = plain.replace(/\s+/g, " ").trim();
  const q = query.trim().toLowerCase();
  if (q) {
    const at = flat.toLowerCase().indexOf(q);
    if (at > 40) return "…" + flat.slice(at - 30, at + 150);
  }
  return flat.slice(0, 180);
}

/** Wrap case-insensitive matches of `query` in <mark>. */
export function highlight(text: string, query: string, markClass?: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const out: ReactNode[] = [];
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  let i = 0;
  let k = 0;
  for (;;) {
    const at = lower.indexOf(ql, i);
    if (at < 0) break;
    if (at > i) out.push(text.slice(i, at));
    out.push(<mark key={k++} className={markClass}>{text.slice(at, at + q.length)}</mark>);
    i = at + q.length;
  }
  if (i < text.length) out.push(text.slice(i));
  return out;
}
