/** Side drawer for one todo: title, due date, reminder (alarm linked to the todo), notes, focus. */
import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Crosshair, Trash2, X } from "lucide-react";
import { Button, Field, IconButton, Input, TextArea, cx } from "../../components/ui";
import { BellToggle, HoldButton, TimeWheel, type TimeValue } from "../../components/reactbits";
import { todayKey as getTodayKey } from "../../lib/dates";
import { useFocus } from "../focus/FocusContext";
import { alarmsForTodo, deleteAlarm, saveAlarm, type Alarm } from "../alarms/api";
import { updateTodo, type Todo } from "./repo";
import { dueLabel, isOverdue, shiftKey } from "./due";
import s from "./TodoDetail.module.css";

const pad = (n: number) => String(n).padStart(2, "0");
const toHHMM = (t: TimeValue) => `${pad(t.hours)}:${pad(t.minutes)}`;
const fromHHMM = (v: string): TimeValue => { const [h, m] = v.split(":").map(Number); return { hours: h || 0, minutes: m || 0 }; };

function whenText(dateKey: string, today: string) {
  const l = dueLabel(dateKey, today);
  return /^(Today|Tomorrow|Yesterday)$/.test(l) ? l.toLowerCase() : `on ${l}`;
}

function defaultReminderTime(due: string | null, today: string): TimeValue {
  if (due && due > today) return { hours: 9, minutes: 0 };
  const h = new Date().getHours() + 1;
  return h > 23 ? { hours: 23, minutes: 30 } : { hours: h, minutes: 0 };
}

export function TodoDetail({ todo, parent, focusCount, onClose, onDelete }: {
  todo: Todo;
  parent?: Todo | null;
  focusCount: number;
  onClose: () => void;
  onDelete: () => void;
}) {
  const today = getTodayKey();
  const focus = useFocus();
  const [title, setTitle] = useState(todo.title);
  const [notes, setNotes] = useState(todo.notes);
  const notesTimer = useRef<number | undefined>(undefined);

  // Re-seed drafts when switching todos or when the row is renamed elsewhere.
  useEffect(() => { setTitle(todo.title); }, [todo.id, todo.title]);
  useEffect(() => { setNotes(todo.notes); }, [todo.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveTitle = () => {
    const t = title.trim();
    if (!t) setTitle(todo.title);
    else if (t !== todo.title) void updateTodo(todo.id, { title: t });
  };
  const flushNotes = (v: string) => {
    window.clearTimeout(notesTimer.current);
    if (v !== todo.notes) void updateTodo(todo.id, { notes: v });
  };
  const onNotes = (v: string) => {
    setNotes(v);
    window.clearTimeout(notesTimer.current);
    notesTimer.current = window.setTimeout(() => flushNotes(v), 600);
  };
  useEffect(() => () => window.clearTimeout(notesTimer.current), []);

  const setDue = (v: string | null) => { if (v !== todo.due_date) void updateTodo(todo.id, { due_date: v }); };

  // ---- reminder --------------------------------------------------------------------------------
  const [alarm, setAlarm] = useState<Alarm | null>(null);
  const [reminderOn, setReminderOn] = useState(false);
  const [time, setTime] = useState<TimeValue>(() => defaultReminderTime(todo.due_date, today));
  const [reminderErr, setReminderErr] = useState<string | null>(null);
  const alarmRef = useRef<Alarm | null>(null);
  alarmRef.current = alarm;
  const timeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let live = true;
    setAlarm(null); setReminderOn(false); setReminderErr(null);
    setTime(defaultReminderTime(todo.due_date, today));
    alarmsForTodo(todo.id).then((list) => {
      if (!live) return;
      const a = list[0] ?? null;
      setAlarm(a); setReminderOn(!!a);
      if (a) setTime(fromHHMM(a.time));
    }).catch(() => {});
    return () => { live = false; window.clearTimeout(timeTimer.current); };
  }, [todo.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const persistReminder = async (t: TimeValue) => {
    try {
      const a = await saveAlarm({
        id: alarmRef.current?.id, time: toHHMM(t), label: todo.title, repeatDays: [],
        date: todo.due_date ?? today, todoId: todo.id,
      });
      setAlarm(a); setReminderErr(null);
    } catch (e) {
      setReminderErr(e instanceof Error ? e.message : "Couldn't save the reminder.");
    }
  };

  // Keep the linked alarm's label and date in step with the todo.
  const synced = useRef({ title: todo.title, due: todo.due_date });
  useEffect(() => {
    const prev = synced.current;
    synced.current = { title: todo.title, due: todo.due_date };
    if (alarmRef.current && reminderOn && (prev.title !== todo.title || prev.due !== todo.due_date)) void persistReminder(time);
  }, [todo.title, todo.due_date]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleReminder = async (on: boolean) => {
    setReminderOn(on);
    setReminderErr(null);
    window.clearTimeout(timeTimer.current);
    if (on) { await persistReminder(time); return; }
    try {
      const list = await alarmsForTodo(todo.id);
      await Promise.all(list.map((a) => deleteAlarm(a.id)));
      setAlarm(null);
    } catch (e) {
      setReminderErr(e instanceof Error ? e.message : "Couldn't remove the reminder.");
    }
  };

  const onTime = (t: TimeValue) => {
    setTime(t);
    window.clearTimeout(timeTimer.current);
    timeTimer.current = window.setTimeout(() => void persistReminder(t), 400);
  };

  const reminderDate = todo.due_date ?? today;
  const passed = reminderDate < today || (reminderDate === today && toHHMM(time) <= toHHMM({ hours: new Date().getHours(), minutes: new Date().getMinutes() }));

  const panelRef = useRef<HTMLElement>(null);
  // Esc closes (unless typing in a field: then Esc just leaves the field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = document.activeElement as HTMLElement | null;
      if (el && panelRef.current?.contains(el) && /INPUT|TEXTAREA/.test(el.tagName)) { el.blur(); return; }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const overdue = isOverdue(todo.due_date, todo.done, today);

  return (
    <motion.aside
      ref={panelRef}
      className={s.panel}
      role="complementary"
      aria-label="Todo details"
      initial={{ x: 32, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 32, opacity: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 38 }}
    >
      <header className={s.head}>
        <span className={s.crumb}>{parent ? <>Subtodo of <b>{parent.title}</b></> : todo.done ? "Done" : "Todo"}</span>
        <IconButton label="Close details" onClick={onClose}><X size={16} /></IconButton>
      </header>

      <div className={s.body}>
        <textarea className={cx(s.title, todo.done && s.titleDone)} value={title} rows={1} aria-label="Title"
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ""))}
          onBlur={saveTitle}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }} />

        <Field label="Due">
          <div className={s.dueRow}>
            {[{ k: today, l: "Today" }, { k: shiftKey(today, 1), l: "Tomorrow" }, { k: shiftKey(today, 7), l: "Next week" }].map((o) => (
              <button key={o.l} type="button" className={cx(s.pill, todo.due_date === o.k && s.pillOn)} onClick={() => setDue(o.k)}>{o.l}</button>
            ))}
            <Input type="date" className={s.date} value={todo.due_date ?? ""} aria-label="Due date"
              onChange={(e) => setDue(e.target.value || null)} />
            {todo.due_date && <button type="button" className={s.clear} onClick={() => setDue(null)}>Clear</button>}
          </div>
          {todo.due_date && (
            <div className={cx(s.hint, overdue && s.hintStrong)}>
              {overdue ? `Overdue since ${dueLabel(todo.due_date, today)}` : dueLabel(todo.due_date, today)}
            </div>
          )}
        </Field>

        <Field label="Reminder">
          <div className={s.reminderHead}>
            <BellToggle checked={reminderOn} onChange={(v) => void toggleReminder(v)} label={reminderOn ? "Turn reminder off" : "Turn reminder on"} />
            <span className={s.reminderText}>
              {reminderOn ? <>Rings {whenText(reminderDate, today)} at <span className="mono">{toHHMM(time)}</span></> : "No reminder"}
            </span>
          </div>
          {reminderOn && (
            <motion.div className={s.wheel} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }}>
              <TimeWheel value={time} onChange={onTime} minuteStep={5} />
            </motion.div>
          )}
          {reminderOn && passed && <div className={s.hint}>That time has already passed. Pick a later time or a due date.</div>}
          {reminderErr && <div className={cx(s.hint, s.hintStrong)} role="alert">{reminderErr}</div>}
        </Field>

        <Field label="Notes">
          <TextArea value={notes} placeholder="Add a note…" rows={5} className={s.notes}
            onChange={(e) => onNotes(e.target.value)} onBlur={() => flushNotes(notes)} />
        </Field>

        <Field label="Focus">
          <div className={s.focusRow}>
            <span className={s.focusCount}>
              {focusCount > 0 ? <><span className="mono">◷ {focusCount}</span> focus session{focusCount === 1 ? "" : "s"}</> : "No focus sessions yet"}
            </span>
            {!todo.done && (
              <Button variant="primary" size="sm" onClick={() => focus.lockIn(todo.id)}>
                <Crosshair size={14} /> Lock in on this
              </Button>
            )}
          </div>
        </Field>
      </div>

      <footer className={s.foot}>
        <HoldButton onComplete={onDelete} variant="outline" size="sm" label="Hold to delete">
          <Trash2 size={14} /> Hold to delete
        </HoldButton>
      </footer>
    </motion.aside>
  );
}
