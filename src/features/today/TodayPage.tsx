/**
 * Today: a dense dashboard. Header (greeting, date, clock, next alarm) and week strip on top, then a masonry of
 * collapsible, reorderable cards (CardGrid): Focus, Today's tasks, Timeline, In progress, Up next, Quick note.
 * Keys: L lock in (or open the running session), N new task, Esc back to today in the timeline.
 */
import { TodayToolbar, revealCard } from "./collapse";
import { CardGrid } from "./CardGrid";
import { useEffect, useMemo, useRef, useState } from "react";
import { useIsPresent } from "motion/react";
import { addDays, format, parseISO } from "date-fns";
import { Undo2 } from "lucide-react";
import { useNav } from "../../app/nav";
import { startOfDayMs, toDateKey } from "../../lib/dates";
import { useFocus } from "../focus/FocusContext";
import { useTaskData } from "../todos/useTaskData";
import { eventsOnDay, formatMinutes, isTyping, useEventsRange, useFocusMinutes, useNow } from "./data";
import { plannedTodos, useRepeats } from "../todos/planned";
import { Header } from "./Header";
import { DayStrip } from "./DayStrip";
import { FocusHero } from "./FocusHero";
import { TasksCard } from "./TasksCard";
import { Timeline } from "./Timeline";
import { InProgress, QuickNote, UpNext } from "./Side";
import { useDayFade } from "./dayFade";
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

  const selectedEvents = useMemo(() => (selEventsRaw ? eventsOnDay(selEventsRaw, parseISO(selected)) : null), [selEventsRaw, selected]);

  // A picked day other than today: its tasks (future: due then, plus repeats that will land; past: what was finished).
  const repeats = useRepeats();
  const otherDay = selected === today ? null : selected;
  const dayTasks = useMemo(() => {
    if (!otherDay) return [];
    if (otherDay < today) {
      const from = startOfDayMs(parseISO(otherDay)), to = startOfDayMs(addDays(parseISO(otherDay), 1));
      return data.tasks.filter((t) => t.done && (t.done_at ?? 0) >= from && (t.done_at ?? 0) < to);
    }
    return [...data.tasks.filter((t) => t.due_date === otherDay), ...plannedTodos(repeats, data.tasks, [otherDay], today)];
  }, [otherDay, today, data.tasks, repeats]);
  const selectedDue = useMemo(
    () => (selected === today ? [] : selected < today ? data.tasks.filter((t) => t.due_date === selected) : dayTasks),
    [data.tasks, selected, today, dayTasks]);
  const dayFocus = useFocusMinutes(otherDay && otherDay < today ? otherDay : null);
  const summaryFadeRef = useDayFade<HTMLDivElement>("summary", selected);
  const daySummary = otherDay && (
    <div className={s.dayInfo} aria-live="polite" ref={summaryFadeRef}>
      <span className={s.dayInfoDate}>{format(parseISO(otherDay), "EEEE, d MMMM")}</span>
      <span className="mono">
        {dayTasks.length} {otherDay < today ? "done" : dayTasks.length === 1 ? "task" : "tasks"}
        {selectedEvents && ` · ${selectedEvents.length} ${selectedEvents.length === 1 ? "event" : "events"}`}
        {dayFocus ? ` · ${formatMinutes(dayFocus)} focus` : ""}
      </span>
      <button type="button" className={s.linkBtn} onClick={() => setPicked(null)}><Undo2 size={12} /> Today</button>
    </div>
  );

  // Keyboard shortcuts. Latest values via ref so the listener is bound once.
  // `present` is false during the exit fade to another screen: keys then belong to the next screen.
  const present = useIsPresent();
  const live = useRef({ f, go, present, pastPicked: false });
  live.current = { f, go, present, pastPicked: !!picked && picked < today };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!live.current.present) return;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector("dialog[open]")) return;
      const k = e.key.toLowerCase();
      if (k === "l") {
        e.preventDefault();
        const { f: fc, go: nav } = live.current;
        if (fc.status === "idle") fc.lockIn(fc.todoId); else nav("focus");
      } else if (k === "n") {
        e.preventDefault();
        // The add input may be unavailable: past day picked (no input), card hidden or collapsed (inert body).
        if (live.current.pastPicked) setPicked(null);
        revealCard("tasks");
        let tries = 0;
        const tryFocus = () => {
          const el = addRef.current;
          if (el && !el.closest("[inert]")) { el.focus(); return; }
          if (++tries < 10) requestAnimationFrame(tryFocus);
        };
        requestAnimationFrame(tryFocus);
      } else if (e.key === "Escape") {
        setPicked(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const cards = {
    focus: <FocusHero data={data} candidates={candidates} style={at(2)} />,
    doing: <InProgress data={data} tasks={doing} style={at(5)} />,
    note: <QuickNote style={at(7)} />,
    tasks: <TasksCard ref={addRef} data={data} open={open} doneToday={doneToday} today={today} day={otherDay} dayTasks={dayTasks} style={at(3)} />,
    upnext: <UpNext now={nowDate} data={data} events={events ?? []} onPreview={setSelected} style={at(6)} />,
    timeline: <Timeline day={selected} isToday={selected === today} now={nowDate} events={selectedEvents} dueTasks={selectedDue}
      data={data} onBackToToday={() => setPicked(null)} style={at(4)} />,
  };
  return (
    <div className={s.page}>
      <div className={s.inner}>
        <div className={s.top}>
          <Header now={nowDate} />
          <DayStrip now={nowDate} tasks={data.tasks} selected={selected} onSelect={setSelected} />
        </div>

        <TodayToolbar lead={daySummary} />
        <CardGrid cards={cards} />
      </div>
    </div>
  );
}
