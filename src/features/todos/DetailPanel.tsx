/**
 * Kanban-4 style side panel: slides in from the right over the board (no backdrop), Esc or × closes.
 * Header (id + stage chip), editable title, Subject / Priority / Due / Reminder / Tags rows,
 * "Move to" grid, description, subtasks, activity, hold-to-delete.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { fade, spring, useReduceMotion } from "../../lib/motion";
import { ChevronDown, Crosshair, Trash2, X } from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { HoldButton } from "../../components/reactbits";
import { todayKey } from "../../lib/dates";
import { useFocus } from "../focus/FocusContext";
import { toast } from "../../app/contextMenu";
import { isDragging } from "./dnd";
import { deleteTodo, PRIORITIES, restoreTodos, STAGES, updateTodo, type Stage, type Todo } from "./repo";
import type { TaskData } from "./useTaskData";
import { shiftKey } from "./due";
import { PriorityBars } from "./detailBits";
import { DetailReminder } from "./detailReminder";
import { DetailTags } from "./detailTags";
import { DetailSubtasks } from "./detailSubtasks";
import { DetailActivity } from "./detailActivity";
import s from "./DetailPanel.module.css";
import { sfx } from "../../lib/sfx";

export interface DetailPanelProps {
  taskId: string | null;
  data: TaskData;
  onClose: () => void;
}

function findTask(data: TaskData, id: string | null): Todo | null {
  if (!id) return null;
  const top = data.tasks.find((t) => t.id === id);
  if (top) return top;
  for (const list of Object.values(data.subtasks)) {
    const hit = list.find((t) => t.id === id);
    if (hit) return hit;
  }
  return null;
}

export function DetailPanel({ taskId, data, onClose }: DetailPanelProps) {
  const task = findTask(data, taskId);
  const reduce = useReduceMotion();
  const panelRef = useRef<HTMLElement>(null);

  // Esc: leave a field first, close any open popover (handled by them), else close the panel.
  useEffect(() => {
    if (!task) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isDragging()) return;
      if (document.querySelector("dialog[open], [role='dialog'][aria-modal='true']")) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && panelRef.current?.contains(el) && /INPUT|TEXTAREA|SELECT/.test(el.tagName)) { el.blur(); return; }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, !!task]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <AnimatePresence>
      {task && (
        <motion.aside
          key="detail-panel"
          ref={panelRef}
          className={s.panel}
          role="complementary"
          aria-label="Task details"
          initial={reduce ? { opacity: 0 } : { x: "100%" }}
          animate={reduce ? { opacity: 1 } : { x: 0 }}
          exit={reduce ? { opacity: 0 } : { x: "100%" }}
          transition={reduce ? fade : spring.default}
        >
          <PanelContent key={task.id} task={task} data={data} onClose={onClose} />
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

function PanelContent({ task, data, onClose }: { task: Todo; data: TaskData; onClose: () => void }) {
  const today = todayKey();
  const focus = useFocus();
  const parent = task.parent_id ? data.tasks.find((t) => t.id === task.parent_id) ?? null : null;
  const stageLabel = STAGES.find((x) => x.value === task.stage)?.label ?? "";

  // ---- title
  const [title, setTitle] = useState(task.title);
  useEffect(() => { setTitle(task.title); }, [task.title]);
  const saveTitle = () => {
    const t = title.trim();
    if (!t) setTitle(task.title);
    else if (t !== task.title) void updateTodo(task.id, { title: t });
  };

  // ---- description (debounced)
  const [notes, setNotes] = useState(task.notes);
  const notesTimer = useRef<number | undefined>(undefined);
  const notesLatest = useRef({ value: task.notes, saved: task.notes });
  const flushNotes = () => {
    window.clearTimeout(notesTimer.current);
    const { value, saved } = notesLatest.current;
    if (value !== saved) { notesLatest.current.saved = value; void updateTodo(task.id, { notes: value }); }
  };
  const onNotes = (v: string) => {
    setNotes(v);
    notesLatest.current.value = v;
    window.clearTimeout(notesTimer.current);
    notesTimer.current = window.setTimeout(flushNotes, 600);
  };
  useEffect(() => () => flushNotes(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const setDue = (v: string | null) => { if (v !== task.due_date) void updateTodo(task.id, { due_date: v }); };
  const setStage = (st: Stage) => { if (st !== task.stage) void updateTodo(task.id, { stage: st }); };

  const onDelete = async () => {
    try {
      const ids = await deleteTodo(task.id);
      sfx("whoosh");
      onClose();
      toast(`Deleted “${task.title}”`, { undo: () => void restoreTodos(ids) });
    } catch (e) {
      console.error("Delete failed", e);
      toast("Couldn't delete the task");
    }
  };

  return (
    <>
      <header className={s.head}>
        <span className={cx(s.id, "mono")} title={task.id}>#{task.id.slice(0, 4).toUpperCase()}</span>
        <span className={cx(s.stageChip, task.stage === "done" && s.stageDone, task.stage === "doing" && s.stageDoing)}>{stageLabel}</span>
        <span className={s.headSpacer} />
        <IconButton label="Close details" onClick={onClose}><X size={16} /></IconButton>
      </header>

      <div className={s.body}>
        {parent && <div className={s.crumb}>Subtask of <b>{parent.title}</b></div>}
        <textarea className={cx(s.title, task.done && s.titleDone)} value={title} rows={1} aria-label="Title"
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ""))}
          onBlur={saveTitle}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }} />

        <dl className={s.rows}>
          <div className={s.row}>
            <dt className={s.rowLabel}>Subject</dt>
            <dd className={s.rowValue}><SubjectPicker task={task} data={data} /></dd>
          </div>

          <div className={s.row}>
            <dt className={s.rowLabel}>Priority</dt>
            <dd className={s.rowValue}>
              <div className={s.prioGroup} role="radiogroup" aria-label="Priority">
                {PRIORITIES.map((p) => (
                  <button key={p.value} type="button" role="radio" aria-checked={task.priority === p.value} title={p.label}
                    className={cx(s.prio, task.priority === p.value && s.prioOn)}
                    onClick={() => { if (task.priority !== p.value) void updateTodo(task.id, { priority: p.value }); }}>
                    <PriorityBars priority={p.value} className={s.prioBars} /> P{p.value}
                  </button>
                ))}
              </div>
            </dd>
          </div>

          <div className={s.row}>
            <dt className={s.rowLabel}>Due date</dt>
            <dd className={s.rowValue}>
              <div className={s.dueRow}>
                <input type="date" className={s.date} value={task.due_date ?? ""} aria-label="Due date"
                  onChange={(e) => setDue(e.target.value || null)} />
                <button type="button" className={cx(s.pill, task.due_date === today && s.pillOn)} onClick={() => setDue(today)}>Today</button>
                <button type="button" className={cx(s.pill, task.due_date === shiftKey(today, 1) && s.pillOn)} onClick={() => setDue(shiftKey(today, 1))}>Tomorrow</button>
                {task.due_date && <button type="button" className={s.link} onClick={() => setDue(null)}>Clear</button>}
              </div>
            </dd>
          </div>

          <div className={s.row}>
            <dt className={s.rowLabel}>Reminder</dt>
            <dd className={s.rowValue}><DetailReminder task={task} today={today} /></dd>
          </div>

          <div className={s.row}>
            <dt className={s.rowLabel}>Tags</dt>
            <dd className={s.rowValue}><DetailTags task={task} data={data} /></dd>
          </div>
        </dl>

        {!task.parent_id && (
          <section className={s.section}>
            <h3 className={s.sectionTitle}>Move to</h3>
            <div className={s.moveGrid}>
              {STAGES.map((st) => (
                <button key={st.value} type="button" className={cx(s.move, task.stage === st.value && s.moveOn)}
                  aria-pressed={task.stage === st.value} onClick={() => setStage(st.value)}>
                  {st.label}
                </button>
              ))}
              <button type="button" className={cx(s.move, s.moveFocus)} disabled={task.done} onClick={() => focus.lockIn(task.id)}>
                <Crosshair size={14} /> Lock in on this
              </button>
            </div>
          </section>
        )}

        <section className={s.section}>
          <h3 className={s.sectionTitle}>Description</h3>
          <textarea className={s.desc} value={notes} placeholder="Add a description…" aria-label="Description"
            onChange={(e) => onNotes(e.target.value)} onBlur={flushNotes} />
        </section>

        {!task.parent_id && <DetailSubtasks task={task} subtasks={data.subtasks[task.id] ?? []} />}

        <DetailActivity task={task} data={data} />
      </div>

      <footer className={s.foot}>
        <HoldButton onComplete={() => void onDelete()} variant="ghost" size="sm" label="Hold to delete">
          <Trash2 size={14} /> Hold to delete
        </HoldButton>
      </footer>
    </>
  );
}

/** Dropdown of subjects with their color dot, plus "None". */
function SubjectPicker({ task, data }: { task: Todo; data: TaskData }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = task.subject_id ? data.subjectById[task.subject_id] : null;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); } };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey, true); };
  }, [open]);

  const pick = (id: string | null) => {
    setOpen(false);
    if (id !== task.subject_id) void updateTodo(task.id, { subject_id: id });
  };

  return (
    <div className={s.menuWrap} ref={ref}>
      <button type="button" className={s.select} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {current ? <><ColorDot color={current.color} /> {current.name}</> : <span className={s.muted}>None</span>}
        <ChevronDown size={14} className={s.chev} />
      </button>
      {open && (
        <ul className={s.menu} role="listbox" aria-label="Subject">
          <li role="option" aria-selected={!current}>
            <button type="button" className={cx(s.menuItem, !current && s.menuItemOn)} onClick={() => pick(null)}>
              <span className={s.dotSpace} /> None
            </button>
          </li>
          {data.subjects.map((sub) => (
            <li key={sub.id} role="option" aria-selected={current?.id === sub.id}>
              <button type="button" className={cx(s.menuItem, current?.id === sub.id && s.menuItemOn)} onClick={() => pick(sub.id)}>
                <ColorDot color={sub.color} /> {sub.name}
              </button>
            </li>
          ))}
          {!data.subjects.length && <li className={s.menuEmpty}>No subjects yet</li>}
        </ul>
      )}
    </div>
  );
}
