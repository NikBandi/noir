/** Reminder row: BellToggle → TimeWheel → an alarm linked to the todo (one-off on its due date, or today). */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { dur, ease, useReduceMotion } from "../../lib/motion";
import { BellToggle, TimeWheel, type TimeValue } from "../../components/reactbits";
import { cx } from "../../components/ui";
import { alarmsForTodo, deleteAlarm, saveAlarm, type Alarm } from "../alarms/api";
import type { Todo } from "./repo";
import { dueLabel } from "./due";
import s from "./DetailPanel.module.css";

const pad = (n: number) => String(n).padStart(2, "0");
const toHHMM = (t: TimeValue) => `${pad(t.hours)}:${pad(t.minutes)}`;
const fromHHMM = (v: string): TimeValue => { const [h, m] = v.split(":").map(Number); return { hours: h || 0, minutes: m || 0 }; };
const to12 = (t: TimeValue) => `${t.hours % 12 === 0 ? 12 : t.hours % 12}:${pad(t.minutes)} ${t.hours < 12 ? "AM" : "PM"}`;

function whenText(dateKey: string, today: string) {
  const l = dueLabel(dateKey, today);
  return /^(Today|Tomorrow|Yesterday)$/.test(l) ? l.toLowerCase() : `on ${l}`;
}

function defaultReminderTime(due: string | null, today: string): TimeValue {
  if (due && due > today) return { hours: 9, minutes: 0 };
  const h = new Date().getHours() + 1;
  return h > 23 ? { hours: 23, minutes: 30 } : { hours: h, minutes: 0 };
}

export function DetailReminder({ task, today }: { task: Todo; today: string }) {
  const reduce = useReduceMotion();
  const [alarm, setAlarm] = useState<Alarm | null>(null);
  const [on, setOn] = useState(false);
  const [time, setTime] = useState<TimeValue>(() => defaultReminderTime(task.due_date, today));
  const [err, setErr] = useState<string | null>(null);
  const alarmRef = useRef<Alarm | null>(null);
  alarmRef.current = alarm;
  const timeTimer = useRef<number | undefined>(undefined);
  const latest = useRef(task);
  latest.current = task;

  useEffect(() => {
    let live = true;
    alarmsForTodo(task.id).then((list) => {
      if (!live) return;
      const a = list[0] ?? null;
      setAlarm(a); setOn(!!a);
      if (a) setTime(fromHHMM(a.time));
    }).catch(() => {});
    return () => { live = false; window.clearTimeout(timeTimer.current); };
  }, [task.id]);

  const persist = async (t: TimeValue) => {
    const cur = latest.current;
    try {
      const a = await saveAlarm({
        id: alarmRef.current?.id, time: toHHMM(t), label: cur.title, repeatDays: [], date: cur.due_date ?? today, todoId: cur.id,
      });
      setAlarm(a); setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't save the reminder.");
    }
  };

  // Keep the linked alarm's label and date in step with the task.
  const synced = useRef({ title: task.title, due: task.due_date });
  useEffect(() => {
    const prev = synced.current;
    synced.current = { title: task.title, due: task.due_date };
    // Clearing the due date switches the reminder off (repo.updateTodo disables it): don't re-save it as on.
    if (task.due_date === null && prev.due !== null) { window.clearTimeout(timeTimer.current); setOn(false); return; }
    if (alarmRef.current && on && (prev.title !== task.title || prev.due !== task.due_date)) void persist(time);
  }, [task.title, task.due_date]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async (next: boolean) => {
    setOn(next); setErr(null);
    window.clearTimeout(timeTimer.current);
    if (next) { await persist(time); return; }
    try {
      const list = await alarmsForTodo(task.id);
      await Promise.all(list.map((a) => deleteAlarm(a.id)));
      setAlarm(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't remove the reminder.");
    }
  };

  const onTime = (t: TimeValue) => {
    setTime(t);
    window.clearTimeout(timeTimer.current);
    timeTimer.current = window.setTimeout(() => void persist(t), 400);
  };

  const date = task.due_date ?? today;
  const nowT = new Date();
  const passed = date < today || (date === today && toHHMM(time) <= toHHMM({ hours: nowT.getHours(), minutes: nowT.getMinutes() }));

  return (
    <div className={s.reminder}>
      <div className={s.reminderHead}>
        <BellToggle checked={on} onChange={(v) => void toggle(v)} label={on ? "Turn reminder off" : "Turn reminder on"} size={20} />
        <span className={s.reminderText}>
          {on ? <>Rings {whenText(date, today)} at <span className="mono">{to12(time)}</span></> : <span className={s.muted}>No reminder</span>}
        </span>
      </div>
      <AnimatePresence initial={false}>
        {on && (
          <motion.div key="wheel" className={s.wheel}
            initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1, transition: { duration: dur.base, ease: ease.out } }}
            exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { height: 0, opacity: 0, transition: { duration: dur.quick, ease: ease.out } }}>
            <TimeWheel value={time} onChange={onTime} minuteStep={5} label="Reminder time" />
          </motion.div>
        )}
      </AnimatePresence>
      {on && passed && <div className={s.hint}>That time has passed.</div>}
      {err && <div className={cx(s.hint, s.hintStrong)} role="alert">{err}</div>}
    </div>
  );
}
