/** Greeting, date and a one-line summary on the left; live clock and next-alarm pill on the right; week strip below. */
import { addDays, format, isToday, isTomorrow, startOfWeek } from "date-fns";
import { AlarmClock } from "lucide-react";
import { cx } from "../../components/ui";
import { useNav } from "../../app/nav";
import { toDateKey } from "../../lib/dates";
import type { CalEvent } from "../calendar/events";
import type { Todo } from "../todos/repo";
import { eventsOnDay, formatIn, formatMinutes, useNextAlarm, useNow } from "./data";
import s from "./Today.module.css";

const greeting = (h: number) => (h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");

export function Header({ now, openToday, eventsToday, focusMinutes }: { now: Date; openToday: number; eventsToday: number; focusMinutes: number }) {
  const summary = [
    openToday ? `${openToday} ${openToday === 1 ? "task" : "tasks"} left` : "All clear",
    eventsToday ? `${eventsToday} ${eventsToday === 1 ? "event" : "events"}` : "no events",
    focusMinutes ? `${formatMinutes(focusMinutes)} focused` : "no focus yet",
  ];
  return (
    <header className={cx(s.header, s.enter)} style={{ ["--i" as string]: 0 }}>
      <div className={s.headLeft}>
        <div className={s.greeting}>{greeting(now.getHours())}</div>
        <h1 className={s.date}>{format(now, "EEEE, MMMM d")}</h1>
        <p className={s.summary}>{summary.map((part, i) => <span key={i}>{part}</span>)}</p>
      </div>
      <div className={s.headRight}>
        <Clock />
        <AlarmPill now={now} />
      </div>
    </header>
  );
}

/** Own component so the per-second tick re-renders only this. */
function Clock() {
  const t = useNow(1000);
  return (
    <div className={cx(s.clock, "mono")} role="timer" aria-label={format(t, "h:mm a")}>
      {format(t, "HH:mm")}<span className={s.clockSec}>{format(t, ":ss")}</span>
    </div>
  );
}

function AlarmPill({ now }: { now: Date }) {
  const { go } = useNav();
  const next = useNextAlarm(Math.floor(now.getTime() / 60_000));
  if (!next) {
    return (
      <button type="button" className={cx(s.pill, s.pillQuiet)} onClick={() => go("alarms")} title="Open Alarms">
        <AlarmClock size={13} aria-hidden /> No alarms set
      </button>
    );
  }
  const at = new Date(next.at);
  const day = isToday(at) ? "" : isTomorrow(at) ? "Tomorrow " : `${format(at, "EEE")} `;
  return (
    <button type="button" className={s.pill} onClick={() => go("alarms")}
      title={next.alarm.label ? `${next.alarm.label} · open Alarms` : "Open Alarms"}>
      <AlarmClock size={13} aria-hidden />
      <span className="mono">{day}{format(at, "H:mm")}</span>
      <span className={s.pillSep}>·</span>
      <span>{formatIn(next.at - now.getTime())}</span>
    </button>
  );
}

/** Mon–Sun of the current week; dots for open tasks (filled) and events (hollow). Click previews that day. */
export function WeekStrip({ now, tasks, events, selected, onSelect }: {
  now: Date; tasks: Todo[]; events: CalEvent[]; selected: string; onSelect: (key: string) => void;
}) {
  const monday = startOfWeek(now, { weekStartsOn: 1 });
  const today = toDateKey(now);
  return (
    <nav className={cx(s.week, s.enter)} style={{ ["--i" as string]: 1 }} aria-label="This week">
      {Array.from({ length: 7 }, (_, i) => {
        const d = addDays(monday, i);
        const key = toDateKey(d);
        const open = tasks.filter((t) => !t.done && t.due_date === key).length;
        const evs = eventsOnDay(events, d).length;
        const label = `${format(d, "EEEE, MMMM d")}: ${open} open ${open === 1 ? "task" : "tasks"}, ${evs} ${evs === 1 ? "event" : "events"}`;
        return (
          <button key={key} type="button" aria-pressed={selected === key} aria-label={label} title={label}
            className={cx(s.weekDay, key === today && s.weekToday, selected === key && s.weekSel, key < today && s.weekPast)}
            onClick={() => onSelect(key)}>
            <span className={s.weekName}>{format(d, "EEE")}</span>
            <span className={cx(s.weekNum, "mono")}>{format(d, "d")}</span>
            <span className={s.weekDots} aria-hidden>
              {Array.from({ length: Math.min(open, 4) }, (_, j) => <i key={`t${j}`} className={s.dotTask} />)}
              {Array.from({ length: Math.min(evs, 3) }, (_, j) => <i key={`e${j}`} className={s.dotEvent} />)}
              {(open > 4 || evs > 3) && <span className={s.dotMore}>+</span>}
              {open + evs === 0 && <i className={s.dotNone} />}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
