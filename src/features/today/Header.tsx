/** Greeting, date and a one-line summary on the left; live clock and next-alarm pill on the right. */
import { format, isToday, isTomorrow } from "date-fns";
import { AlarmClock } from "lucide-react";
import { cx } from "../../components/ui";
import { useNav } from "../../app/nav";
import { formatIn, formatMinutes, useNextAlarm, useNow } from "./data";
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
