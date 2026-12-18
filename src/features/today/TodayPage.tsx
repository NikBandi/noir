/**
 * Today: a dense dashboard. Header (greeting, date, clock, next alarm) and week strip on top, then a 12-column
 * grid of cards: Focus, Today's tasks, Timeline, In progress, Up next, Quick note. Columns collapse when narrow.
 * Keys: L lock in (or open the running session), N new task, Esc back to today in the timeline.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, max as maxDate, min as minDate, parseISO, startOfWeek } from "date-fns";
import { useNav } from "../../app/nav";
import { startOfDayMs, toDateKey } from "../../lib/dates";
import { useFocus } from "../focus/FocusContext";
import { useTaskData } from "../todos/useTaskData";
import { eventsOnDay, isTyping, useEventsRange, useNow } from "./data";
import { Header, WeekStrip } from "./Header";
import { FocusHero } from "./FocusHero";
import { TasksCard } from "./TasksCard";
import { Timeline } from "./Timeline";
import { InProgress, QuickNote, UpNext } from "./Side";
import s from "./Today.module.css";

const at = (i: number) => ({ ["--i" as string]: i });

export function TodayPage() {
  const nowDate = useNow(30_000);
  const today = toDateKey(nowDate);
  const data = useTaskData();
  const f = useFocus();
  const { go } = useNav();
  const addRef = useRef<HTMLInputElement>(null);

  const [selected, setSelected] = useState(today);
  useEffect(() => { setSelected(today); }, [today]); // midnight rollover

  // One events query covering this week and the next 3 days.
  const [fromMs, toMs] = useMemo(() => {
    const d = parseISO(today);
    const monday = startOfWeek(d, { weekStartsOn: 1 });
    return [startOfDayMs(minDate([monday, d])), startOfDayMs(maxDate([addDays(monday, 7), addDays(d, 4)]))];
  }, [today]);
  const events = useEventsRange(fromMs, toMs);

  const { open, doneToday, doing, candidates } = useMemo(() => {
    const dayStart = startOfDayMs(parseISO(today));
    const open = data.tasks.filter((t) => !t.done && !!t.due_date && t.due_date <= today);
    const doneToday = data.tasks
      .filter((t) => t.done && !!t.due_date && t.due_date <= today && (t.done_at ?? 0) >= dayStart)
      .sort((a, b) => (b.done_at ?? 0) - (a.done_at ?? 0));
    const doing = data.tasks.filter((t) => t.stage === "doing");
    const seen = new Set<string>();
    const candidates = [...open, ...doing, ...data.tasks.filter((t) => !t.done)].filter((t) => !seen.has(t.id) && !!seen.add(t.id));
    return { open, doneToday, doing, candidates };
  }, [data.tasks, today]);

  const todayEvents = useMemo(() => (events ? eventsOnDay(events, parseISO(today)) : null), [events, today]);
  const selectedEvents = useMemo(() => (events ? eventsOnDay(events, parseISO(selected)) : null), [events, selected]);
  const selectedDue = useMemo(
    () => (selected === today ? [] : data.tasks.filter((t) => t.due_date === selected)),
    [data.tasks, selected, today]);

  // Keyboard shortcuts. Latest values via ref so the listener is bound once.
  const live = useRef({ f, go });
  live.current = { f, go };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector("dialog[open]")) return;
      const k = e.key.toLowerCase();
      if (k === "l") {
        e.preventDefault();
        const { f: fc, go: nav } = live.current;
        if (fc.status === "idle") fc.lockIn(fc.todoId); else nav("focus");
      } else if (k === "n") {
        e.preventDefault();
        addRef.current?.focus();
      } else if (e.key === "Escape") {
        setSelected(toDateKey(new Date()));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className={s.page}>
      <div className={s.inner}>
        <div className={s.top}>
          <Header now={nowDate} openToday={open.length} eventsToday={todayEvents?.length ?? 0} focusMinutes={f.stats.minutes} />
          <WeekStrip now={nowDate} tasks={data.tasks} events={events ?? []} selected={selected} onSelect={setSelected} />
        </div>

        <div className={s.grid}>
          <div className={s.aFocus}><FocusHero data={data} candidates={candidates} style={at(2)} /></div>
          <div className={s.aTasks}><TasksCard ref={addRef} data={data} open={open} doneToday={doneToday} today={today} style={at(3)} /></div>
          <div className={s.aTime}>
            <Timeline day={selected} isToday={selected === today} now={nowDate} events={selectedEvents} dueTasks={selectedDue}
              data={data} onBackToToday={() => setSelected(today)} style={at(4)} />
          </div>
          <div className={s.aDoing}><InProgress data={data} tasks={doing} style={at(5)} /></div>
          <div className={s.aNext}><UpNext now={nowDate} data={data} events={events ?? []} onPreview={setSelected} style={at(6)} /></div>
          <div className={s.aNote}><QuickNote style={at(7)} /></div>
        </div>
      </div>
    </div>
  );
}
