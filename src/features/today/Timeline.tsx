/**
 * Compact vertical hour timeline for one day: all-day lane, timed events (time blocks linked to a task are
 * drawn dashed with a target glyph), and a now-line on today. Click anything → Calendar.
 */
import { CardBody, CardToggle, cardClick, useCardOpen } from "./collapse";
import { useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { format, parseISO } from "date-fns";
import { MapPin, Target } from "lucide-react";
import { ColorDot, cx } from "../../components/ui";
import { chipStyle } from "../../lib/palette";
import { useCalendarAccounts } from "../calendar/sync/useSync";
import { useNav } from "../../app/nav";
import { startOfDayMs } from "../../lib/dates";
import type { CalEvent } from "../calendar/events";
import type { Todo } from "../todos/repo";
import type { TaskData } from "../todos/useTaskData";
import { useDayFade } from "./dayFade";
import s from "./Today.module.css";

const HOUR_PX = 40;

interface Placed { ev: CalEvent; top: number; height: number; col: number; cols: number }

/** Minutes past local midnight by wall clock (not elapsed ms, which is an hour off on DST days), clamped to the day. */
function wallMin(ms: number, dayStart: number): number {
  if (ms <= dayStart) return 0;
  const next = new Date(dayStart);
  next.setDate(next.getDate() + 1);
  if (ms >= next.getTime()) return 24 * 60;
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

/** Greedy column packing: overlapping events share the width. */
function place(events: CalEvent[], dayStart: number, startHour: number): Placed[] {
  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((p) => p.col + 1));
    for (const p of cluster) p.cols = cols;
    out.push(...cluster);
    cluster = [];
  };
  for (const ev of [...events].sort((a, b) => a.start_at - b.start_at || b.end_at - a.end_at)) {
    const startMin = wallMin(ev.start_at, dayStart);
    const endMin = Math.min(24 * 60, Math.max(startMin + 15, wallMin(ev.end_at, dayStart)));
    if (ev.start_at >= clusterEnd) flush();
    const used = new Set(cluster.filter((p) => p.ev.end_at > ev.start_at).map((p) => p.col));
    let col = 0;
    while (used.has(col)) col++;
    cluster.push({ ev, top: ((startMin / 60) - startHour) * HOUR_PX, height: Math.max(18, ((endMin - startMin) / 60) * HOUR_PX - 2), col, cols: 1 });
    clusterEnd = Math.max(clusterEnd, ev.end_at);
  }
  flush();
  return out;
}

export function Timeline({ day, isToday, now, events, dueTasks, data, style }: {
  day: string; isToday: boolean; now: Date; events: CalEvent[] | null; dueTasks: Todo[]; data: TaskData; style?: CSSProperties;
}) {
  const open_timeline = useCardOpen("timeline");
  const { go } = useNav();
  const { calendarById } = useCalendarAccounts();
  // Same colour as Calendar: the event's subject, else its calendar's colour.
  const colorOf = (ev: CalEvent) => (ev.subject_id ? data.subjectById[ev.subject_id]?.color : undefined)
    ?? (ev.calendar_id ? calendarById[ev.calendar_id]?.color : undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fadeRef = useDayFade<HTMLDivElement>("timeline", day);
  const allDayFadeRef = useDayFade<HTMLDivElement>("timelineAllDay", day);
  // The title becomes the picked date: fade it with the rest, as the tasks header does.
  const headFadeRef = useDayFade<HTMLDivElement>("timelineHead", day);
  const date = parseISO(day);
  const dayStart = startOfDayMs(date);

  const [allDay, timed] = useMemo(() => {
    const isAllDay = (e: CalEvent) => e.all_day || e.end_at - e.start_at >= 86_400_000;
    return [(events ?? []).filter(isAllDay), (events ?? []).filter((e) => !isAllDay(e))];
  }, [events]);

  const [startHour, endHour] = useMemo(() => {
    let a = 7, b = 22;
    for (const e of timed) {
      a = Math.min(a, Math.floor(wallMin(e.start_at, dayStart) / 60));
      b = Math.max(b, Math.ceil(wallMin(e.end_at, dayStart) / 60));
    }
    if (isToday) { a = Math.min(a, now.getHours()); b = Math.max(b, Math.min(24, now.getHours() + 1)); }
    return [a, b];
  }, [timed, dayStart, isToday, now]);

  const placed = useMemo(() => place(timed, dayStart, startHour), [timed, dayStart, startHour]);
  const nowTop = isToday ? ((now.getHours() + now.getMinutes() / 60) - startHour) * HOUR_PX : null;
  const nextEv = isToday ? timed.find((e) => e.end_at > now.getTime()) : undefined;

  // Scroll so "now" (or the first event) sits about a quarter down, once per day shown.
  const scrolledFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || events === null || scrolledFor.current === day) return;
    const first = scrolledFor.current === null;
    scrolledFor.current = day;
    const anchor = nowTop ?? placed[0]?.top ?? (9 - startHour) * HOUR_PX;
    const top = Math.max(0, anchor - el.clientHeight / 4);
    // First paint lands in place; a day change glides there instead of jumping (instant under reduced motion).
    if (first || document.documentElement.dataset.motion === "off" || document.documentElement.dataset.motion === "reduced") el.scrollTop = top;
    else el.scrollTo({ top, behavior: "smooth" });
  }, [day, events, nowTop, placed, startHour]);

  return (
    <section data-collapsed={!open_timeline[0] || undefined} onClick={(e) => cardClick(e, open_timeline)} className={cx(s.card, s.timelineCard)} style={style} aria-label={isToday ? "Today's timeline" : `Agenda for ${format(date, "EEEE, MMMM d")}`}>
      <div className={s.cardHead} data-card-head ref={headFadeRef}>
        <CardToggle isOpen={open_timeline[0]} onToggle={open_timeline[1]}>{isToday ? "Timeline" : format(date, "EEEE, MMM d")}</CardToggle>
        <button type="button" className={s.linkBtn} onClick={() => go("calendar")}>Calendar</button>
      </div>
      <CardBody id="timeline" open={open_timeline[0]}>
        {isToday && nextEv && (
          <p className={s.upcomingLine}>
            <span className={s.upcomingWhen}>{nextEv.start_at <= now.getTime() ? "Now" : `In ${Math.max(1, Math.round((nextEv.start_at - now.getTime()) / 60_000))} min`}</span>
            <span className={s.upcomingTitle}>{nextEv.title || "Untitled"}</span>
          </p>
        )}

        {(allDay.length > 0 || dueTasks.length > 0) && (
          <div className={s.allDay} ref={allDayFadeRef}>
            {allDay.map((e) => {
              const color = colorOf(e);
              return (
              <button key={e.id} type="button" className={cx(s.allDayItem, color && s.tlTinted)} style={color ? chipStyle(color) : undefined}
                onClick={() => go("calendar")} title={e.title}>
                <span>{e.title || "Untitled"}</span>
              </button>
              );
            })}
            {dueTasks.map((t) => (
              <button key={t.id} type="button" className={cx(s.allDayItem, s.allDayTask, t.done && s.taskDone)} onClick={() => go("todos")} title={`Due: ${t.title}`}>
                {t.subject_id && data.subjectById[t.subject_id] ? <ColorDot color={data.subjectById[t.subject_id].color} /> : <span className={s.checkGlyph} />}
                <span className={s.taskTitle}>{t.title}</span>
              </button>
            ))}
          </div>
        )}

        <div className={s.tlScroll} ref={scrollRef}>
          <div className={s.tl} ref={fadeRef} style={{ height: (endHour - startHour) * HOUR_PX }}>
            {Array.from({ length: endHour - startHour }, (_, i) => (
              <div key={i} className={s.tlHour} style={{ top: i * HOUR_PX }}>
                <span className={cx(s.tlLabel, nowTop !== null && Math.abs(nowTop - i * HOUR_PX) < 16 && s.tlLabelHidden)}>{String(startHour + i).padStart(2, "0")}</span>
              </div>
            ))}
            <div className={s.tlLane} onClick={() => go("calendar")}>
              {placed.map(({ ev, top, height, col, cols }) => {
                const past = isToday && ev.end_at <= now.getTime();
                const color = colorOf(ev);
                return (
                  <button key={ev.id} type="button"
                    className={cx(s.tlEvent, ev.todo_id && s.tlBlock, color && s.tlTinted, past && s.tlPast, height < 30 && s.tlTight)}
                    style={{ ...(color ? chipStyle(color) : undefined), top, height, left: `calc(${(col / cols) * 100}% + 1px)`, width: `calc(${100 / cols}% - 3px)` }}
                    onClick={(e) => { e.stopPropagation(); go("calendar"); }}
                    title={`${format(ev.start_at, "H:mm")}–${format(ev.end_at, "H:mm")} ${ev.title}${ev.location ? ` · ${ev.location}` : ""}`}>
                    <span className={s.tlEvTitle}>
                      {ev.todo_id && <Target size={11} aria-hidden />}
                      {ev.title || "Untitled"}
                    </span>
                    <span className={s.tlEvTime}>{format(ev.start_at, "H:mm")}–{format(ev.end_at, "H:mm")}</span>
                    {ev.location && height >= 52 && <span className={s.tlEvLoc}><MapPin size={10} aria-hidden /> {ev.location}</span>}
                  </button>
                );
              })}
              {events !== null && timed.length === 0 && (
                <div className={s.tlEmpty} style={{ top: Math.max(0, (nowTop ?? (10 - startHour) * HOUR_PX) + 12) }}>
                  Nothing scheduled
                </div>
              )}
            </div>
            {nowTop !== null && nowTop >= 0 && (
              <div className={s.nowLine} style={{ top: nowTop }} aria-label={`Now, ${format(now, "H:mm")}`}>
                <span className={s.nowLabel}>{format(now, "H:mm")}</span>
              </div>
            )}
          </div>
        </div>
      </CardBody>
    </section>
  );
}
