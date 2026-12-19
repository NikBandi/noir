/**
 * Small pieces shared by DetailPanel, MinimalView, DoneView and WeekView:
 * priority bars, task meta (subject dot, tags, due chip), relative times, focus-session history and an undo toast.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import { differenceInCalendarDays, format, isSameYear } from "date-fns";
import { Chip, ColorDot, cx } from "../../components/ui";
import { db } from "../../lib/db";
import type { Priority, Todo } from "./repo";
import type { TaskData } from "./useTaskData";
import { dueLabel, isOverdue } from "./due";
import s from "./detailBits.module.css";

/** Three ascending bars (same glyph as TaskCard's PriorityBars); P1 fills all three. Recolorable via --bar-on/--bar-off for inverted buttons. */
export function PriorityBars({ priority, className }: { priority: Priority; className?: string }) {
  const filled = 4 - priority;
  return (
    <span className={cx(s.bars, className)} role="img" aria-label={`Priority ${priority}`}>
      {[1, 2, 3].map((i) => <span key={i} className={cx(s.bar, i <= filled && s.barOn)} style={{ height: 2 + i * 3 }} />)}
    </span>
  );
}

/** Due chip: "Today", "Tue 22"; overdue shows inverted. */
export function DueChip({ task, today }: { task: Todo; today: string }) {
  if (!task.due_date) return null;
  return (
    <span className={cx(s.due, isOverdue(task.due_date, task.done, today) && s.dueOver)}>{dueLabel(task.due_date, today)}</span>
  );
}

/** Subject dot + tag chips for a row. */
export function TaskMeta({ task, data, showTags = true }: { task: Todo; data: TaskData; showTags?: boolean }) {
  const subject = task.subject_id ? data.subjectById[task.subject_id] : null;
  const tags = showTags ? task.tag_ids.map((id) => data.tagById[id]).filter(Boolean) : [];
  if (!subject && !tags.length) return null;
  return (
    <span className={s.meta}>
      {subject && <span className={s.subject} title={subject.name}><ColorDot color={subject.color} /></span>}
      {tags.map((t) => <Chip key={t.id} color={t.color}>{t.name}</Chip>)}
    </span>
  );
}

/** "just now", "5m ago", "2h ago", "yesterday", "Dec 18", "Dec 18, 2025". */
export function relTime(ms: number, nowMs = Date.now()): string {
  const diff = nowMs - ms;
  const days = differenceInCalendarDays(nowMs, ms);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000 && days === 0) return `${Math.floor(diff / 60_000)}m ago`;
  if (days === 0) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (days === 1) return "yesterday";
  return format(ms, isSameYear(ms, nowMs) ? "MMM d" : "MMM d, yyyy");
}

/** "Today", "Yesterday", "Mon 15 Dec" (+ year when not this year). */
export function dayHeading(ms: number, nowMs = Date.now()): string {
  const days = differenceInCalendarDays(nowMs, ms);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return format(ms, isSameYear(ms, nowMs) ? "EEE d MMM" : "EEE d MMM yyyy");
}

export interface FocusSessionRow { id: string; started_at: number; ended_at: number | null; planned_min: number }

/** Completed focus sessions tied to a todo, newest first. */
export async function focusSessionsFor(todoId: string): Promise<FocusSessionRow[]> {
  return (await db()).select<FocusSessionRow[]>(
    `SELECT id, started_at, ended_at, planned_min FROM focus_sessions
     WHERE todo_id = $1 AND completed = 1 AND kind = 'focus' AND deleted_at IS NULL ORDER BY started_at DESC`, [todoId]);
}

// ---- undo toast -------------------------------------------------------------------------------------

interface ToastState { id: number; message: string; undo?: () => void }

/** `show(message, undo?)` puts up a toast for `ms`; render `node` once. */
export function useUndoToast(ms = 5000): { show: (message: string, undo?: () => void) => void; node: ReactNode } {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const reduce = useReduceMotion();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const dismiss = useCallback(() => { window.clearTimeout(timer.current); setToast(null); }, []);
  const show = useCallback((message: string, undo?: () => void) => {
    window.clearTimeout(timer.current);
    setToast({ id: Date.now(), message, undo });
    timer.current = window.setTimeout(() => setToast(null), ms);
  }, [ms]);
  const node = (
    <AnimatePresence>
      {toast && (
        <motion.div key={toast.id} className={s.toast} role="status"
          initial={reduce ? { opacity: 0, x: "-50%" } : { opacity: 0, y: 8, x: "-50%" }}
          animate={{ opacity: 1, y: 0, x: "-50%" }}
          exit={reduce ? { opacity: 0, x: "-50%" } : { opacity: 0, y: 8, x: "-50%" }}
          transition={{ type: "spring", visualDuration: 0.22, bounce: 0 }}>
          <span className={s.toastText}>{toast.message}</span>
          {toast.undo && (
            <button type="button" className={s.toastUndo} onClick={() => { toast.undo?.(); dismiss(); }}>Undo</button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
  return { show, node };
}
