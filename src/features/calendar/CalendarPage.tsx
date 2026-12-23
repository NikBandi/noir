/**
 * Calendar: full-window Day / Week / Month views over Noir, Google and Outlook events plus todos with
 * due dates. Layout: collapsible side panel (mini month, subject filters, accounts, unscheduled tasks)
 * + main grid. Google / Outlook sync lives in ./sync (started below, once per app run).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, motion, useAnimate } from "motion/react";
import { dur, ease, fade, spring, useMotionLevel, useReduceMotion } from "../../lib/motion";
import { addDays, isSameDay, startOfMonth } from "date-fns";
import { ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import { Button, IconButton } from "../../components/ui";
import { RubberSegment } from "../../components/reactbits";
import { getSetting, setSetting } from "../../lib/settings";
import { toDateKey } from "../../lib/dates";
import { useNow } from "../../lib/clock";
import { isPlanned, plannedTodos, useRepeats } from "../todos/planned";
import { listTodos, onTodosChanged, setTodoDone, updateTodo, type Todo } from "../todos/repo";
import { listSubjects, type Subject } from "../todos/subjects";
import {
  createEvent, deleteEvent, getEvent, listEvents, onEventsChanged, restoreEvent, updateEvent, type CalEvent, type EventInput, type EventPatch,
} from "./events";
import { HOUR_H, MIN_MS, monthGrid, nextHalfHour, onDay, rangeFor, rangeTitle, snap, step, atMinutes, type CalView } from "./calUtils";
import { TimeGrid } from "./TimeGrid";
import { MonthGrid } from "./MonthGrid";
import { NO_SUBJECT, SidePanel } from "./SidePanel";
import { EventModal, QuickEditor, type EditTarget, type EventSaveHandler } from "./EventEditor";
import type { CalViewProps, Draft, TaskPreview } from "./shared";
import { NOIR_CALENDAR, startCalendarSync } from "./sync/engine";
import { useCalendarAccounts } from "./sync/useSync";
import { SyncControls } from "./sync/SyncControls";
import { calendarChoices } from "./sync/CalendarPicker";
import { useShortcut } from "../../app/shortcuts";
import s from "./Calendar.module.css";

// App.tsx imports this page eagerly, so background calendar sync starts with the app.
startCalendarSync();

const VIEW_OPTIONS: { value: CalView; label: string }[] = [
  { value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" },
];

interface Toast { id: number; message: string; undo?: () => void }

/** Scroll-to-now request ids, unique for the app run: TimeGrid remembers the last one it served across remounts. */
let nowScrollSeq = 0;
interface TaskDrag { todo: Todo; x: number; y: number }

export function CalendarPage() {
  const reduce = useReduceMotion();
  const [view, setViewState] = useState<CalView>("week");
  const [anchor, setAnchor] = useState(() => new Date());
  const [miniMonth, setMiniMonth] = useState(() => startOfMonth(new Date()));
  const [sideOpen, setSideOpenState] = useState(true);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  /** The persisted view just arrived from settings (not a switch the user made). */
  const viewFromSettings = useRef(false);

  const [events, setEvents] = useState<CalEvent[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [todosLoaded, setTodosLoaded] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const cals = useCalendarAccounts();
  const choices = useMemo(() => calendarChoices(cals.accounts, cals.calendars), [cals.accounts, cals.calendars]);
  const canEdit = useCallback(
    (ev: CalEvent) => ev.source === "noir" || !ev.calendar_id || cals.calendarById[ev.calendar_id]?.can_write !== false,
    [cals.calendarById]);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  /**
   * Where a new event goes: a writable, shown remote calendar, else Noir (matches the picker, which
   * leaves hidden calendars out, so a new event never lands somewhere invisible).
   */
  const placeFor = (calendarId: string | null | undefined): Pick<EventInput, "source" | "calendar_id"> => {
    const id = calendarId ?? cals.defaultCalendarId;
    const cal = id && id !== NOIR_CALENDAR ? cals.calendarById[id] : undefined;
    return cal?.can_write && cal.visible ? { source: cal.provider, calendar_id: cal.id } : { source: "noir", calendar_id: null };
  };

  const [taskDrag, setTaskDrag] = useState<TaskDrag | null>(null);
  const [taskPreview, setTaskPreview] = useState<TaskPreview | null>(null);
  const [dropDateKey, setDropDateKey] = useState<string | null>(null);

  // ---- persisted settings ----
  useEffect(() => {
    void (async () => {
      const [v, side, hid] = await Promise.all([
        getSetting<CalView>("calendar.view", "week"),
        getSetting<boolean>("calendar.sidebar", true),
        getSetting<string[]>("calendar.hiddenSubjects", []),
      ]);
      if (v === "day" || v === "week" || v === "month") setViewState((cur) => { if (cur !== v) viewFromSettings.current = true; return v; });
      setSideOpenState(side !== false);
      setHidden(new Set(Array.isArray(hid) ? hid : []));
    })().catch(() => {});
  }, []);
  const setView = useCallback((v: CalView) => { setViewState(v); void setSetting("calendar.view", v).catch(() => {}); }, []);
  const setSideOpen = (v: boolean) => { setSideOpenState(v); void setSetting("calendar.sidebar", v).catch(() => {}); };
  const toggleSubject = (id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      void setSetting("calendar.hiddenSubjects", [...next]).catch(() => {});
      return next;
    });
  };

  // Keep the mini month on the anchor's month when navigating.
  useEffect(() => { setMiniMonth(startOfMonth(anchor)); }, [anchor]);

  // ---- data: only the visible ranges (main grid + mini month) ----
  const range = useMemo(() => rangeFor(view, anchor), [view, anchor]);
  const mini = useMemo(() => monthGrid(miniMonth), [miniMonth]);
  const loadFrom = Math.min(range.from.getTime(), mini.from.getTime());
  const loadTo = Math.max(range.to.getTime(), mini.to.getTime());

  const evSeq = useRef(0);
  useEffect(() => {
    const load = async () => {
      const mine = ++evSeq.current;
      try {
        const rows = await listEvents(loadFrom, loadTo);
        if (mine === evSeq.current) setEvents(rows);
      } catch { /* db not ready */ }
    };
    void load();
    return onEventsChanged(() => void load());
  }, [loadFrom, loadTo]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [t, sub] = await Promise.all([listTodos(), listSubjects()]);
        if (alive) { setTodos(t); setSubjects(sub); setTodosLoaded(true); }
      } catch { /* db not ready */ }
    };
    void load();
    const off = onTodosChanged(() => void load());
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => { alive = false; off(); window.removeEventListener("focus", onFocus); };
  }, []);

  const subjectById = useMemo(() => Object.fromEntries(subjects.map((x) => [x.id, x])), [subjects]);
  const todoById = useMemo(() => Object.fromEntries(todos.map((t) => [t.id, t])), [todos]);
  const shownSubject = useCallback((id: string | null) => !hidden.has(id && subjectById[id] ? id : NO_SUBJECT), [hidden, subjectById]);

  const visibleEvents = useMemo(() => events.filter((ev) => shownSubject(ev.subject_id)), [events, shownSubject]);
  // Repeating tasks also show on the future days they will land on (planned, read-only) across the loaded range.
  const repeats = useRepeats();
  const todayKey = toDateKey(useNow(60_000));
  const dueTasks = useMemo(() => {
    const keys: string[] = [];
    for (let d = new Date(loadFrom); d.getTime() < loadTo; d = addDays(d, 1)) keys.push(toDateKey(d));
    return [...todos, ...plannedTodos(repeats, todos, keys, todayKey)].filter((t) => t.due_date && shownSubject(t.subject_id));
  }, [todos, repeats, loadFrom, loadTo, todayKey, shownSubject]);
  const unscheduled = useMemo(
    () => todos.filter((t) => !t.parent_id && !t.done && !t.due_date && shownSubject(t.subject_id))
      .sort((a, b) => a.priority - b.priority || a.sort_order - b.sort_order),
    [todos, shownSubject]);

  const dotKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const d of mini.days) if (visibleEvents.some((ev) => onDay(ev, d))) keys.add(toDateKey(d));
    for (const t of dueTasks) if (!t.done && t.due_date) keys.add(t.due_date);
    return keys;
  }, [mini, visibleEvents, dueTasks]);

  // ---- toast ----
  const showToast = useCallback((message: string, undo?: () => void) => {
    window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), message, undo });
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // ---- mutations ----
  const changeTime = useCallback((ev: CalEvent, start: number, end: number) => {
    if (!canEditRef.current(ev)) { showToast("That calendar is read-only."); return; }
    setEvents((prev) => prev.map((e) => (e.id === ev.id ? { ...e, start_at: start, end_at: end } : e)));
    void (async () => {
      await updateEvent(ev.id, { start_at: start, end_at: end });
      if (ev.todo_id && !isSameDay(start, ev.start_at)) await updateTodo(ev.todo_id, { due_date: toDateKey(new Date(start)) });
    })().catch((err) => {
      console.error(err);
      // Put it back where it was: the screen must not show a time that wasn't saved.
      setEvents((prev) => prev.map((e) => (e.id === ev.id ? { ...e, start_at: ev.start_at, end_at: ev.end_at } : e)));
      showToast("Couldn't move the event. Try again.");
    });
  }, [showToast]);

  const removeEvent = useCallback((ev: CalEvent) => {
    if (!canEditRef.current(ev)) { showToast("That calendar is read-only."); return; }
    setEvents((prev) => prev.filter((e) => e.id !== ev.id));
    setSelectedId((id) => (id === ev.id ? null : id));
    setEditTarget(null);
    deleteEvent(ev.id).catch((err) => {
      console.error(err);
      setEvents((prev) => (prev.some((e) => e.id === ev.id) ? prev : [...prev, ev]));
      showToast("Couldn't delete the event. Try again.");
    });
    showToast(`Deleted “${ev.title || "(No title)"}”`, () => void restoreEvent(ev.id));
  }, [showToast]);

  /** A new event in a subject the filters hide would vanish the moment it's saved: show that subject again. */
  const revealSubject = (id: string | null | undefined) => {
    const key = id && subjectById[id] ? id : NO_SUBJECT;
    if (hidden.has(key)) toggleSubject(key);
  };

  const saveDraft = async (d: Draft) => {
    setDraft(null);
    try {
      const ev = await createEvent({
        title: d.title ?? "", start_at: d.start_at, end_at: d.end_at, all_day: d.all_day, subject_id: d.subject_id ?? null, todo_id: d.todo_id ?? null,
        ...placeFor(d.calendar_id),
      });
      revealSubject(ev.subject_id);
      setSelectedId(ev.id);
    } catch (err) {
      console.error(err);
      setDraft(d); // keep what was typed
      showToast("Couldn't save the event. Try again.");
    }
  };

  const saveModal: EventSaveHandler = async (target, values, changed) => {
    setEditTarget(null);
    if (target.kind === "new") {
      const { calendar_id: calendarId, ...fields } = values;
      try {
        const ev = await createEvent({ ...fields, todo_id: target.draft.todo_id ?? null, ...placeFor(calendarId) });
        revealSubject(ev.subject_id);
        setSelectedId(ev.id);
      } catch (err) {
        console.error(err);
        setEditTarget(target);
        showToast("Couldn't save the event. Try again.");
      }
      return;
    }
    const ev = target.event;
    if (!canEdit(ev)) { showToast("That calendar is read-only."); return; }
    // Write only what the user changed, onto the row as it is now: a sync may have pulled remote
    // changes to other fields while the editor was open.
    const patch: EventPatch = { ...changed };
    if (!Object.keys(patch).length) return;
    const cur = (await getEvent(ev.id).catch(() => null)) ?? ev;
    const start = patch.start_at ?? cur.start_at, end = patch.end_at ?? cur.end_at;
    if (end <= start) {
      // One edge moved past the other one's new remote value: keep the times the form showed.
      Object.assign(patch, { start_at: values.start_at, end_at: values.end_at, all_day: values.all_day });
    }
    setEvents((prev) => prev.map((e) => (e.id === ev.id ? { ...e, ...cur, ...patch } : e)));
    try {
      await updateEvent(ev.id, patch);
      if (ev.todo_id && patch.start_at !== undefined && !isSameDay(patch.start_at, cur.start_at)) {
        await updateTodo(ev.todo_id, { due_date: toDateKey(new Date(patch.start_at)) });
      }
    } catch (err) {
      console.error(err);
      setEvents((prev) => prev.map((e) => (e.id === ev.id ? cur : e)));
      setEditTarget(target); // reopen the editor so they can try again
      showToast("Couldn't save the event. Try again.");
    }
  };

  const toggleTask = useCallback((t: Todo) => {
    if (isPlanned(t)) return;
    setTodos((prev) => prev.map((x) => (x.id === t.id ? { ...x, done: !t.done } : x)));
    void setTodoDone(t.id, !t.done);
  }, []);

  // ---- navigation ----
  const [nowScroll, setNowScroll] = useState(0);
  const [nowInstant, setNowInstant] = useState(false);
  const goToday = useCallback(() => { setAnchor(new Date()); setNowInstant(false); setNowScroll(++nowScrollSeq); }, []);
  const go = useCallback((dir: 1 | -1) => setAnchor((a) => step(view, a, dir)), [view]);
  const pickDay = useCallback((d: Date) => { setAnchor(d); setView("day"); }, [setView]);
  const jumpTo = (d: Date) => setAnchor(d);

  const newEventAtNextHalfHour = useCallback(() => {
    const start = nextHalfHour();
    setAnchor(new Date(start));
    setSelectedId(null);
    setDraft({ start_at: start, end_at: start + 60 * MIN_MS, all_day: false });
  }, []);

  // ---- keyboard ----
  const kb = useRef({ draft, selectedId, events, go, goToday, setView, newEventAtNextHalfHour, removeEvent });
  kb.current = { draft, selectedId, events, go, goToday, setView, newEventAtNextHalfHour, removeEvent };
  const sc = { group: "Calendar", scope: "calendar" } as const;
  useShortcut({
    ...sc, id: "calendar.esc", keys: "Escape", label: "Close the draft / clear the selection", allowInInputs: true,
    when: () => !!kb.current.draft || !!kb.current.selectedId,
    run: () => { if (kb.current.draft) setDraft(null); else setSelectedId(null); },
  });
  useShortcut({ ...sc, id: "calendar.today", keys: "T", label: "Go to today", run: () => kb.current.goToday() });
  useShortcut({ ...sc, id: "calendar.prev", keys: "ArrowLeft", label: "Previous period", run: () => kb.current.go(-1) });
  useShortcut({ ...sc, id: "calendar.next", keys: "ArrowRight", label: "Next period", run: () => kb.current.go(1) });
  useShortcut({ ...sc, id: "calendar.day", keys: "D", label: "Day view", run: () => kb.current.setView("day") });
  useShortcut({ ...sc, id: "calendar.week", keys: "W", label: "Week view", run: () => kb.current.setView("week") });
  useShortcut({ ...sc, id: "calendar.month", keys: "M", label: "Month view", run: () => kb.current.setView("month") });
  useShortcut({ ...sc, id: "calendar.new", keys: "Mod+N N", label: "New event", run: () => kb.current.newEventAtNextHalfHour() });
  useShortcut({
    ...sc, id: "calendar.delete", keys: "Delete Backspace", label: "Delete the selected event",
    run: () => {
      const k = kb.current;
      const ev = k.events.find((x) => x.id === k.selectedId);
      if (!ev) return false;
      k.removeEvent(ev);
    },
  });

  // ---- drag an unscheduled task onto the calendar (pointer-based: HTML5 DnD is unreliable in WebView2) ----
  const onTaskPointerDown = (todo: Todo, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let active = false;
    let target: { kind: "time"; start: number } | { kind: "date"; key: string } | null = null;

    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      active = true;
      setTaskDrag({ todo, x: ev.clientX, y: ev.clientY });
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const col = el?.closest<HTMLElement>("[data-cal-col]");
      const cell = el?.closest<HTMLElement>("[data-cal-date]");
      if (col) {
        const r = col.getBoundingClientRect();
        const min = Math.min(23 * 60, Math.max(0, snap(((ev.clientY - r.top) / HOUR_H) * 60 - 30)));
        const start = atMinutes(new Date(Number(col.dataset.calCol)), min);
        target = { kind: "time", start };
        setTaskPreview({ start_at: start, end_at: start + 60 * MIN_MS, title: todo.title });
        setDropDateKey(null);
      } else if (cell?.dataset.calDate) {
        target = { kind: "date", key: cell.dataset.calDate };
        setTaskPreview(null);
        setDropDateKey(cell.dataset.calDate);
      } else {
        target = null;
        setTaskPreview(null);
        setDropDateKey(null);
      }
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", esc, true);
      setTaskDrag(null);
      setTaskPreview(null);
      setDropDateKey(null);
      const t = target;
      if (!commit || !active || !t) return;
      if (t.kind === "time") {
        void (async () => {
          const ev = await createEvent({
            title: todo.title, start_at: t.start, end_at: t.start + 60 * MIN_MS, todo_id: todo.id, subject_id: todo.subject_id,
            ...placeFor(null),
          });
          await updateTodo(todo.id, { due_date: toDateKey(new Date(t.start)) });
          setSelectedId(ev.id);
        })().catch((err) => { console.error(err); showToast("Couldn't schedule that task. Try again."); });
      } else {
        updateTodo(todo.id, { due_date: t.key }).catch((err) => { console.error(err); showToast("Couldn't schedule that task. Try again."); });
      }
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); end(false); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", esc, true);
  };

  // Opening Day / Week on a range with today glides the grid to the current time (not on the page's first mount).
  const viewSeen = useRef(false);
  useEffect(() => {
    if (!viewSeen.current) { viewSeen.current = true; return; }
    // The saved view arriving as the page opens lands in place; a switch the user makes glides.
    const instant = viewFromSettings.current;
    viewFromSettings.current = false;
    if (view !== "month" && range.days.some((d) => isSameDay(d, new Date()))) { setNowInstant(instant); setNowScroll(++nowScrollSeq); }
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // Grid change: the new period fades in from the side it came from (next = right, prev = left); a view switch
  // only fades. One element, restarted on every change, so held arrow keys never queue frames or extra grids.
  const [gridScope, animateGrid] = useAnimate<HTMLDivElement>();
  const { level } = useMotionLevel();
  const lastGrid = useRef({ view, start: range.days[0]?.getTime() ?? 0 });
  useLayoutEffect(() => {
    const prev = lastGrid.current;
    const start = range.days[0]?.getTime() ?? 0;
    lastGrid.current = { view, start };
    // A view switch is the keyed crossfade below; this only covers paging within one view.
    if (!gridScope.current || prev.view !== view || prev.start === start || level === "off") return;
    const dir = Math.sign(start - prev.start);
    animateGrid(gridScope.current,
      { opacity: [0.35, 1], x: reduce || !dir ? 0 : [dir * 10, 0] },
      { duration: dur.quick, ease: ease.out });
  }, [view, range]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewProps: CalViewProps = {
    days: range.days,
    scrollToNow: nowScroll,
    scrollToNowInstant: nowInstant,
    events: visibleEvents,
    tasks: dueTasks,
    subjectById,
    todoById,
    calendarById: cals.calendarById,
    canEdit,
    selectedId,
    draft,
    taskPreview,
    dropDateKey,
    onSelect: setSelectedId,
    onOpen: (ev) => { setDraft(null); setSelectedId(ev.id); setEditTarget({ kind: "edit", event: ev }); },
    onDraft: setDraft,
    onChangeTime: changeTime,
    onToggleTask: toggleTask,
    onPickDay: pickDay,
  };

  const title = rangeTitle(view, anchor);
  const closeDraft = useCallback(() => setDraft(null), []);
  const todayVisible = range.days.some((d) => isSameDay(d, new Date())) && (view !== "month" || isSameDay(startOfMonth(anchor), startOfMonth(new Date())));

  return (
    <div className={s.root} data-task-drag={taskDrag ? "" : undefined}>
      {sideOpen && (
        <SidePanel
          miniMonth={miniMonth}
          onMiniMonth={setMiniMonth}
          activeDays={view === "month" ? [] : range.days}
          dotKeys={dotKeys}
          onPickDay={jumpTo}
          subjects={subjects}
          hidden={hidden}
          onToggleSubject={toggleSubject}
          unscheduled={unscheduled}
          subjectById={subjectById}
          onTaskPointerDown={onTaskPointerDown}
          draggingTaskId={taskDrag?.todo.id ?? null}
          accounts={cals.accounts}
          calendars={cals.calendars}
          ready={todosLoaded && cals.loaded}
        />
      )}

      <section className={s.main}>
        <header className={s.header}>
          <IconButton label={sideOpen ? "Hide side panel" : "Show side panel"} onClick={() => setSideOpen(!sideOpen)}>
            {sideOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </IconButton>
          <Button size="sm" onClick={goToday} disabled={todayVisible} title="Today (T)">Today</Button>
          <div className={s.navArrows}>
            <IconButton label="Previous (←)" onClick={() => go(-1)}><ChevronLeft size={17} /></IconButton>
            <IconButton label="Next (→)" onClick={() => go(1)}><ChevronRight size={17} /></IconButton>
          </div>
          <h1 className={s.rangeTitle}>
            <AnimatePresence initial={false}>
              <motion.span key={title} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                transition={level === "off" ? { duration: 0 } : { duration: dur.quick, ease: ease.out }}>{title}</motion.span>
            </AnimatePresence>
          </h1>
          <span className={s.grow} />
          <SyncControls hasAccounts={cals.accounts.length > 0} />
          <IconButton label="New event (N)" onClick={newEventAtNextHalfHour}><Plus size={17} /></IconButton>
          <RubberSegment options={VIEW_OPTIONS} value={view} onChange={setView} size="sm" label="Calendar view" />
        </header>

        <div className={s.body}>
          {/* Week/Day/Month switch: the old view fades out under the new one fading in (both absolutely placed). */}
          <AnimatePresence initial={false}>
            <motion.div key={view} className={s.gridMotion}
              // Keep the paging scope on the live view: the exiting one unmounting later must not null it.
              ref={(el: HTMLDivElement | null) => { if (el) (gridScope as { current: HTMLDivElement }).current = el; }}
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, pointerEvents: "none" }}
              transition={level === "off" ? { duration: 0 } : { duration: dur.base, ease: ease.out }}>
              {view === "month"
                ? <MonthGrid {...viewProps} month={startOfMonth(anchor)} />
                : <TimeGrid {...viewProps} />}
            </motion.div>
          </AnimatePresence>
        </div>
      </section>

      <AnimatePresence>{draft && (
        <QuickEditor key="quick-editor" draft={draft} subjects={subjects} calendars={choices} defaultCalendarId={cals.defaultCalendarId} onChange={setDraft} onSave={saveDraft} onClose={closeDraft}
          onMore={(d) => { setDraft(null); setEditTarget({ kind: "new", draft: d }); }} />
      )}</AnimatePresence>

      <EventModal target={editTarget} subjects={subjects} todoById={todoById}
        calendars={choices} defaultCalendarId={cals.defaultCalendarId} calendarById={cals.calendarById} accountById={cals.accountById}
        onClose={() => setEditTarget(null)} onSave={saveModal} onDelete={removeEvent} />

      {taskDrag && (
        <div className={s.dragGhost} style={{ left: taskDrag.x + 12, top: taskDrag.y + 8 }} aria-hidden>
          {taskDrag.todo.title}
        </div>
      )}

      <AnimatePresence>
        {toast && (
          <motion.div key={toast.id} className={s.toast} role="status"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            transition={reduce ? fade : spring.snappy}>
            <span>{toast.message}</span>
            {toast.undo && (
              <button type="button" className={s.toastUndo}
                onClick={() => { toast.undo?.(); setToast(null); window.clearTimeout(toastTimer.current); }}>Undo</button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
