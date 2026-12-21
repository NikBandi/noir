/**
 * Repeating tasks: when does a repeat land? Pure date logic, no I/O, so it is unit-tested (tests/repeatRule.test.ts).
 * Dates are local 'YYYY-MM-DD' keys, the same format as todos.due_date.
 */

export type RepeatFreq = "daily" | "weekly" | "monthly" | "yearly" | "days";

export interface RepeatRule {
  freq: RepeatFreq;
  /** Weekdays for freq "days": 0 = Sunday … 6 = Saturday. Ignored otherwise. */
  days: number[];
  /** First date it may occur on; weekly/monthly/yearly repeats take their weekday / day / month from it. */
  anchor: string;
}

export const REPEAT_OPTIONS: { value: RepeatFreq | "off"; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
  { value: "days", label: "Days" },
];

/** Monday-first, as shown in the picker. */
export const WEEKDAYS: { value: number; short: string; long: string }[] = [
  { value: 1, short: "M", long: "Monday" }, { value: 2, short: "T", long: "Tuesday" }, { value: 3, short: "W", long: "Wednesday" },
  { value: 4, short: "T", long: "Thursday" }, { value: 5, short: "F", long: "Friday" }, { value: 6, short: "S", long: "Saturday" },
  { value: 0, short: "S", long: "Sunday" },
];

function parse(key: string): { y: number; m: number; d: number; wd: number } {
  const [y, m, d] = key.split("-").map(Number);
  return { y, m, d, wd: new Date(y, m - 1, d).getDay() };
}

const daysInMonth = (y: number, m: number) => new Date(y, m, 0).getDate();

/** True if a task with this rule is due on `key`. A monthly repeat on the 31st falls on the last day of shorter
 *  months; a yearly one on 29 February falls on the 28th in other years. */
export function occursOn(rule: RepeatRule, key: string): boolean {
  if (key < rule.anchor) return false;
  const a = parse(rule.anchor), k = parse(key);
  switch (rule.freq) {
    case "daily": return true;
    case "weekly": return k.wd === a.wd;
    case "days": return rule.days.includes(k.wd);
    case "monthly": return k.d === Math.min(a.d, daysInMonth(k.y, k.m));
    case "yearly": return k.m === a.m && k.d === Math.min(a.d, daysInMonth(k.y, k.m));
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${s}`;
};

/** Short plain description: "Every day", "Every Tuesday", "Mon, Wed, Fri", "Monthly on the 3rd", "Every 4 Jul". */
export function describeRule(rule: RepeatRule): string {
  const a = parse(rule.anchor);
  switch (rule.freq) {
    case "daily": return "Every day";
    case "weekly": return `Every ${WEEKDAYS.find((w) => w.value === a.wd)!.long}`;
    case "monthly": return `Monthly on the ${ordinal(a.d)}`;
    case "yearly": return `Every ${a.d} ${MONTHS[a.m - 1]}`;
    case "days": {
      const on = WEEKDAYS.filter((w) => rule.days.includes(w.value));
      if (on.length === 7) return "Every day";
      if (on.length === 5 && !rule.days.includes(0) && !rule.days.includes(6)) return "Weekdays";
      if (on.length === 2 && rule.days.includes(0) && rule.days.includes(6)) return "Weekends";
      return on.map((w) => w.long.slice(0, 3)).join(", ") || "No days";
    }
  }
}

/**
 * Planned occurrences: the days after `today` (inside `days`) a repeat will land on and has no real copy for yet.
 * Today and earlier are never planned: today's copy is real, and a missed day is gone by design.
 */
export function plannedOn<R extends RepeatRule & { id: string }>(
  repeats: R[], copies: { repeat_id: string | null; due_date: string | null; repeat_day?: string | null }[], days: string[], today: string,
): { repeat: R; date: string }[] {
  // A day is taken by a copy due on it, or by the copy made for it and since moved elsewhere.
  const have = new Set<string>();
  for (const c of copies) {
    if (!c.repeat_id) continue;
    if (c.due_date) have.add(`${c.repeat_id}|${c.due_date}`);
    if (c.repeat_day) have.add(`${c.repeat_id}|${c.repeat_day}`);
  }
  const out: { repeat: R; date: string }[] = [];
  for (const date of days) {
    if (date <= today) continue;
    for (const r of repeats) if (occursOn(r, date) && !have.has(`${r.id}|${date}`)) out.push({ repeat: r, date });
  }
  return out;
}
