/**
 * Noir's voice: short, warm, unhurried lines. Never cheerleading, no exclamation marks, no emoji.
 * Picks are deterministic per day (and per slot), so a line never flickers between renders.
 */

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** Small stable string hash (FNV-1a). */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const pick = <T,>(pool: readonly T[], seed: string): T => pool[hash(seed) % pool.length];

/** Late night: 11pm to 5am. */
export const isLateNight = (d: Date) => d.getHours() >= 23 || d.getHours() < 5;

/* ---- first open of the week ---- */

const WEEK_KEY = "noir.voice.week";
/** Monday-based week id. */
const weekId = (d: Date) => {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(m);
};
/** True all day on the first day Noir is opened in a new week. Records the visit as a side effect. */
function firstDayOfWeek(d: Date): boolean {
  try {
    const raw = localStorage.getItem(WEEK_KEY);
    const saved = raw ? (JSON.parse(raw) as { week?: string; day?: string }) : {};
    if (saved.week !== weekId(d)) {
      localStorage.setItem(WEEK_KEY, JSON.stringify({ week: weekId(d), day: dayKey(d) }));
      return raw !== null; // never on the very first launch ever
    }
    return saved.day === dayKey(d);
  } catch { return false; }
}

/* ---- lines ---- */

export const LINES = {
  lateNight: ["Still up?"],
  morning: ["Morning."],
  afternoon: ["Afternoon."],
  evening: ["Evening."],
  weekday: {
    1: ["Monday."],
    5: ["Friday."],
    6: ["Slow Saturday."],
    0: ["Sunday."],
  } as Partial<Record<number, readonly string[]>>,
  newWeek: ["New week."],
  empty: ["Nothing on the list.", "Clean slate.", "Quiet in here."],
  focusDone: ["That's a good one.", "Nice one."],
  dayDone: ["That's the day."],
} as const;

/** Today's greeting. */
export function greeting(now: Date): string {
  if (isLateNight(now)) return LINES.lateNight[0];
  const day = dayKey(now);
  if (firstDayOfWeek(now) && now.getHours() < 17) return LINES.newWeek[0];
  const weekday = LINES.weekday[now.getDay()];
  // About one day in three a weekday variant replaces the time-of-day line.
  if (weekday && hash(day + "wd") % 3 === 0) return pick(weekday, day);
  const h = now.getHours();
  return h < 12 ? LINES.morning[0] : h < 17 ? LINES.afternoon[0] : LINES.evening[0];
}

/** An empty list. `where` varies the pick between screens on the same day. */
export const emptyLine = (where: string, now = new Date()) => pick(LINES.empty, dayKey(now) + where);

/** A focus session ran to its end. `n` (e.g. sessions today) varies it between sessions. */
export const focusDoneLine = (n = 0, now = new Date()) => pick(LINES.focusDone, dayKey(now) + n);

/** The last open task of the day is done. */
export const dayDoneLine = () => LINES.dayDone[0];

/** Sidebar moon phase (0 new … 1 full) that follows the clock: half at dawn, thin around noon, filling through the
 *  evening, then a crescent from 11pm to 5am so the late hours read as late. */
export function moonPhaseNow(now: Date): number {
  if (isLateNight(now)) return 0.22; // crescent
  const h = now.getHours() + now.getMinutes() / 60;
  // 5am → 0.5 (half), waning to 0.1 at noon, waxing back to 0.5 by 6pm and 0.8 by 11pm.
  if (h < 12) return 0.5 - ((h - 5) / 7) * 0.4;
  if (h < 18) return 0.1 + ((h - 12) / 6) * 0.4;
  return 0.5 + ((h - 18) / 5) * 0.3;
}
