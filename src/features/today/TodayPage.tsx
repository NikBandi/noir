/**
 * Today: a dense dashboard. Header (greeting, date, clock, next alarm) and week strip on top, then a 12-column
 * grid of cards: Focus, Today's tasks, Timeline, In progress, Up next, Quick note. Columns collapse when narrow.
 * Keys: L lock in (or open the running session), N new task, Esc back to today in the timeline.
 */
import { TodayToolbar, useHiddenCards } from "./collapse";
import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, parseISO } from "date-fns";
import { useNav } from "../../app/nav";
import { startOfDayMs, toDateKey } from "../../lib/dates";
import { useFocus } from "../focus/FocusContext";
import { useTaskData } from "../todos/useTaskData";
import { eventsOnDay, isTyping, useEventsRange, useNow } from "./data";
import { Header } from "./Header";
import { DayStrip } from "./DayStrip";
import { FocusHero } from "./FocusHero";
import { TasksCard } from "./TasksCard";
import { Timeline } from "./Timeline";
import { InProgress, QuickNote, UpNext } from "./Side";
import { cx } from "../../components/ui";
import s from "./Today.module.css";

const at = (i: number) => ({ ["--i" as string]: i });

export function TodayPage() {
  const nowDate = useNow(30_000);
  const today = toDateKey(nowDate);
  const data = useTaskData();
  const f = useFocus();
  const { go } = useNav();
  const addRef = useRef<HTMLInputElement>(null);

  // The selected day is *derived*: null means "follow today", so it rolls over at midnight by construction. Only an
  // explicit pick of another day pins it (picking today again un-pins). Previously this was a copy of `today` re-synced
  // by an effect, which left the timeline on yesterday whenever the clock tick was late (hidden/suspended webview) or a
  // day had been previewed.
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? today;
  const setSelected = (key: string) => setPicked(key === toDateKey(new Date()) ? null : key);

  // Today + the next 3 days (header summary, Up next); the selected day is queried on its own.
  const [fromMs, toMs] = useMemo(() => {
    const d = parseISO(today);
    return [startOfDayMs(d), startOfDayMs(addDays(d, 4))];
  }, [today]);
  const events = useEventsRange(fromMs, toMs);
  const selFrom = startOfDayMs(parseISO(selected));
  const selEventsRaw = useEventsRange(selFrom, startOfDayMs(addDays(parseISO(selected), 1)));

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
  const selectedEvents = useMemo(() => (selEventsRaw ? eventsOnDay(selEventsRaw, parseISO(selected)) : null), [selEventsRaw, selected]);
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
        setPicked(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hiddenCards = useHiddenCards();
  return (
    <div className={s.page}>
      <div className={s.inner}>
        <div className={s.top}>
          <Header now={nowDate} openToday={open.length} eventsToday={todayEvents?.length ?? 0} focusMinutes={f.stats.minutes} />
          <DayStrip now={nowDate} tasks={data.tasks} selected={selected} onSelect={setSelected} />
        </div>

        <TodayToolbar />
        <div className={s.grid}>
          {/* Columns are `display: contents` below the wide breakpoint (grid areas place the cards), and flex stacks above it
              so small cards size to content while the list-like cards (tasks, timeline, note) take the remaining height. */}
          <div className={s.colA}>
            {!hiddenCards.has("focus") && <div className={s.aFocus}><FocusHero data={data} candidates={candidates} style={at(2)} /></div>}
            {!hiddenCards.has("doing") && <div className={s.aDoing}><InProgress data={data} tasks={doing} style={at(5)} /></div>}
            {!hiddenCards.has("note") && <div className={cx(s.aNote, s.grow)}><QuickNote style={at(7)} /></div>}
          </div>
          <div className={s.colB}>
            {!hiddenCards.has("tasks") && <div className={cx(s.aTasks, s.grow)}><TasksCard ref={addRef} data={data} open={open} doneToday={doneToday} today={today} style={at(3)} /></div>}
            {!hiddenCards.has("upnext") && <div className={s.aNext}><UpNext now={nowDate} data={data} events={events ?? []} onPreview={setSelected} style={at(6)} /></div>}
          </div>
          <div className={s.colC}>
            {!hiddenCards.has("timeline") && (
            <div className={cx(s.aTime, s.grow)}>
              <Timeline day={selected} isToday={selected === today} now={nowDate} events={selectedEvents} dueTasks={selectedDue}
                data={data} onBackToToday={() => setPicked(null)} style={at(4)} />
            </div>)}
          </div>
        </div>
      </div>
    </div>
  );
}
