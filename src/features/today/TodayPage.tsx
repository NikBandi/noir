import { onEventsChanged } from "../calendar/events";
import { useCallback, useEffect, useState } from "react";
import { format, isToday, isTomorrow, parseISO } from "date-fns";
import { AlarmClock, Timer } from "lucide-react";
import { Button, Checkbox, EmptyState, cx } from "../../components/ui";
import { db, now } from "../../lib/db";
import { startOfDayMs, todayKey } from "../../lib/dates";
import { useNav } from "../../app/nav";
import { PHASE_LABEL, formatClock, useFocus } from "../focus/FocusContext";
import { formatIn, loadNextAlarm, type NextAlarm } from "./nextAlarm";
import s from "./Today.module.css";

interface TodoRow { id: string; title: string; done: number; due_date: string | null }
interface EventRow { id: string; title: string; start_at: number; end_at: number; all_day: number; location: string; source: string }

const greeting = (h: number) => (h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");

/** Re-render every `ms` so relative times stay fresh. */
function useNow(ms: number) {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const iv = window.setInterval(() => setT(new Date()), ms);
    return () => window.clearInterval(iv);
  }, [ms]);
  return t;
}

export function TodayPage() {
  const nowDate = useNow(30_000);
  const day = todayKey();

  return (
    <div className={s.page}>
      <div className={s.inner}>
        <header className={s.header}>
          <div className={s.greeting}>{greeting(nowDate.getHours())}</div>
          <h1 className={s.date}>{format(nowDate, "EEEE, MMMM d")}</h1>
          <NextAlarmLine now={nowDate} />
        </header>

        <div className={s.grid}>
          <div className={s.colMain}>
            <TodaysTodos key={day} />
          </div>
          <div className={s.colSide}>
            <FocusCard />
            <Agenda key={day} />
          </div>
        </div>
      </div>
    </div>
  );
}

function NextAlarmLine({ now: at }: { now: Date }) {
  const [next, setNext] = useState<NextAlarm | null>(null);
  const minuteKey = Math.floor(at.getTime() / 60_000);
  useEffect(() => {
    let cancelled = false;
    loadNextAlarm(new Date()).then((n) => { if (!cancelled) setNext(n); }).catch(console.error);
    return () => { cancelled = true; };
  }, [minuteKey]);
  if (!next) return null;
  const when = isToday(next.at) ? "" : isTomorrow(next.at) ? "tomorrow " : `${format(next.at, "EEE")} `;
  return (
    <p className={s.alarmLine}>
      <AlarmClock size={14} aria-hidden />
      <span>Next alarm {when}{format(next.at, "h:mm a")}</span>
      <span className={s.sep}>·</span>
      <span>{formatIn(next.at.getTime() - at.getTime())}</span>
      {next.label && <><span className={s.sep}>·</span><span className={s.alarmLabel}>{next.label}</span></>}
    </p>
  );
}

function TodaysTodos() {
  const { lockIn, todoId: focusTodo, status } = useFocus();
  const { go } = useNav();
  const [todos, setTodos] = useState<TodoRow[] | null>(null);
  const today = todayKey();

  const load = useCallback(async () => {
    const rows = await (await db()).select<TodoRow[]>(
      `SELECT id, title, done, due_date FROM todos
       WHERE deleted_at IS NULL AND parent_id IS NULL AND due_date IS NOT NULL AND due_date <= $1
         AND (done = 0 OR done_at IS NULL OR done_at >= $2) -- done items only if finished today
       ORDER BY done, due_date, sort_order, created_at`,
      [today, startOfDayMs()],
    );
    setTodos(rows);
  }, [today]);

  useEffect(() => { load().catch((e) => { console.error(e); setTodos([]); }); }, [load]);

  const toggle = async (t: TodoRow, done: boolean) => {
    setTodos((list) => list && list.map((x) => (x.id === t.id ? { ...x, done: done ? 1 : 0 } : x)));
    const ts = now();
    try {
      await (await db()).execute(
        "UPDATE todos SET done = $1, done_at = $2, updated_at = $3 WHERE id = $4",
        [done ? 1 : 0, done ? ts : null, ts, t.id],
      );
    } catch (e) { console.error(e); }
    load().catch(console.error); // re-sort: done items sink
  };

  const open = todos?.filter((t) => !t.done).length ?? 0;

  return (
    <section className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>Today's todos</h2>
        {todos && todos.length > 0 && <span className={s.count}>{open} left</span>}
      </div>
      {todos === null ? null : todos.length === 0 ? (
        <EmptyState title="Nothing due today">
          <Button variant="ghost" size="sm" onClick={() => go("todos")}>Open todos</Button>
        </EmptyState>
      ) : (
        <ul className={s.list}>
          {todos.map((t) => {
            const done = !!t.done;
            const overdue = !done && t.due_date! < today;
            const linked = status !== "idle" && focusTodo === t.id;
            return (
              <li key={t.id} className={cx(s.row, done && s.rowDone)}>
                <Checkbox checked={done} label={done ? `Mark "${t.title}" not done` : `Complete "${t.title}"`} onChange={(v) => toggle(t, v)} />
                <span className={s.rowTitle}>{t.title}</span>
                {overdue && <span className={s.overdue}>{format(parseISO(t.due_date!), "MMM d")}</span>}
                {linked ? (
                  <span className={s.focusing}><Timer size={12} /> Focusing</span>
                ) : !done && (
                  <Button variant="ghost" size="sm" className={s.rowAction} onClick={() => lockIn(t.id)}>Lock in</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function FocusCard() {
  const f = useFocus();
  const { go } = useNav();
  useEffect(() => { f.refreshStats(); }, []); // stats may have changed since the provider last loaded them
  const active = f.status !== "idle";
  return (
    <section className={cx(s.card, s.focusCard)}>
      <div className={s.cardHead}><h2 className={s.cardTitle}>Focus</h2></div>
      <div className={s.stats}>
        <div className={s.stat}><span className={cx(s.statValue, "mono")}>{f.stats.sessions}</span><span className={s.statLabel}>{f.stats.sessions === 1 ? "session" : "sessions"}</span></div>
        <div className={s.stat}><span className={cx(s.statValue, "mono")}>{f.stats.minutes}</span><span className={s.statLabel}>minutes</span></div>
      </div>
      {active ? (
        <button type="button" className={s.lockIn} onClick={() => go("focus")}>
          <span className="mono">{formatClock(f.remainingMs)}</span>
          <span className={s.lockInSub}>{f.status === "paused" ? "Paused" : PHASE_LABEL[f.phase]}{f.todoTitle ? ` · ${f.todoTitle}` : ""}</span>
        </button>
      ) : (
        <button type="button" className={s.lockIn} onClick={() => f.lockIn()}>
          Lock in
          {f.todoTitle && <span className={s.lockInSub}>on {f.todoTitle}</span>}
        </button>
      )}
    </section>
  );
}

function Agenda() {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => onEventsChanged(() => setRev((r) => r + 1)), []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const start = startOfDayMs();
      const end = startOfDayMs(new Date(Date.now() + 86_400_000 + 3_600_000)); // next local midnight (DST-safe)
      const rows = await (await db()).select<EventRow[]>(
        `SELECT id, title, start_at, end_at, all_day, location, source FROM events
         WHERE deleted_at IS NULL AND start_at < $2 AND end_at > $1
         ORDER BY all_day DESC, start_at`,
        [start, end],
      );
      if (!cancelled) setEvents(rows);
    })().catch((e) => { console.error(e); if (!cancelled) setEvents([]); });
    return () => { cancelled = true; };
  }, [rev]);

  return (
    <section className={s.card}>
      <div className={s.cardHead}><h2 className={s.cardTitle}>Agenda</h2></div>
      {events === null ? null : events.length === 0 ? (
        <p className={s.quiet}>Nothing scheduled today.</p>
      ) : (
        <ul className={s.agenda}>
          {events.map((e) => (
            <li key={e.id} className={cx(s.event, s[`src_${e.source}`])}>
              <span className={cx(s.eventTime, "mono")}>
                {e.all_day ? "All day" : `${format(e.start_at, "h:mm")}–${format(e.end_at, "h:mm a")}`}
              </span>
              <span className={s.eventTitle}>{e.title}</span>
              {e.location && <span className={s.eventLoc}>{e.location}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
