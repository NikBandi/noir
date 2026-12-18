/** Next-fire computation for the Today screen's "Next alarm" line. Reads the alarms table directly. */
import { db } from "../../lib/db";

interface AlarmRow { time: string; repeat_days: string; date: string | null; label: string }

export interface NextAlarm { at: Date; label: string }

const parseDays = (raw: string): number[] => {
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : []; } catch { return []; }
};

/** Next time this alarm fires strictly after `from`, or null if it never will (a one-off in the past). */
export function nextFire(a: Pick<AlarmRow, "time" | "repeat_days" | "date">, from: Date = new Date()): Date | null {
  const [h, m] = a.time.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const days = parseDays(a.repeat_days);

  if (days.length) {
    for (let i = 0; i <= 7; i++) {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i, h, m);
      if (d > from && days.includes(d.getDay())) return d;
    }
    return null;
  }
  if (a.date) {
    const [y, mo, da] = a.date.split("-").map(Number);
    const d = new Date(y, mo - 1, da, h, m);
    return d > from ? d : null;
  }
  // One-off without a date: next occurrence of the time.
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, m);
  if (d <= from) d.setDate(d.getDate() + 1);
  return d;
}

export async function loadNextAlarm(from: Date = new Date()): Promise<NextAlarm | null> {
  const rows = await (await db()).select<AlarmRow[]>(
    "SELECT time, repeat_days, date, label FROM alarms WHERE enabled = 1 AND deleted_at IS NULL",
  );
  let best: NextAlarm | null = null;
  for (const r of rows) {
    const at = nextFire(r, from);
    if (at && (!best || at < best.at)) best = { at, label: r.label };
  }
  return best;
}

/** "in 9h 12m", "in 45m", "in 2d 3h". */
export function formatIn(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  if (d) return `in ${d}d${h ? ` ${h}h` : ""}`;
  if (h) return `in ${h}h${m ? ` ${m}m` : ""}`;
  return `in ${m}m`;
}
