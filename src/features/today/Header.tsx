/** The date as the page title; the time and the next alarm, if one is set, on the right. */
import { format, isToday, isTomorrow } from "date-fns";
import { AlarmClock } from "lucide-react";
import { useNav } from "../../app/nav";
import { formatIn, useNextAlarm, useNow } from "./data";
import s from "./Today.module.css";

export function Header({ now }: { now: Date }) {
  return (
    <header className={s.header}>
      <h1 className={s.date}>{format(now, "EEEE, MMMM d")}</h1>
      <div className={s.headRight}>
        <NextAlarm now={now} />
        <Clock />
      </div>
    </header>
  );
}

/** Own component so its tick re-renders only this. Minutes only: a ticking seconds digit pulls the eye all day. */
function Clock() {
  const t = useNow(60_000);
  return <time className={s.clock} dateTime={t.toISOString()}>{format(t, "HH:mm")}</time>;
}

/** Nothing when no alarm is set: an empty state up here is noise, and Alarms is one click away in the sidebar. */
function NextAlarm({ now }: { now: Date }) {
  const { go } = useNav();
  const next = useNextAlarm(Math.floor(now.getTime() / 60_000));
  if (!next) return null;
  const at = new Date(next.at);
  const day = isToday(at) ? "" : isTomorrow(at) ? "Tomorrow " : `${format(at, "EEE")} `;
  return (
    <button type="button" className={s.alarm} onClick={() => go("alarms")}
      title={next.alarm.label ? `${next.alarm.label}. Open Alarms` : "Open Alarms"}>
      <AlarmClock size={13} aria-hidden />
      <span>{day}{format(at, "H:mm")}</span>
      <span className={s.alarmIn}>{formatIn(next.at - now.getTime())}</span>
    </button>
  );
}
