/**
 * Shared card used by Lanes, Board and Week views.
 * Shows: priority bars, subject dot (unless hideSubject), stage quick actions (hover / focus),
 * title, tag chips (if showTags), due chip, subtask progress, focus count.
 */
import type { KeyboardEvent } from "react";
import { ArrowUpRight, Copy, Flag, GripVertical, ListChecks, Repeat, Target, Timer, Trash2 } from "lucide-react";
import { Chip, ColorDot, cx } from "../../components/ui";
import { todayKey } from "../../lib/dates";
import { dueLabel, isOverdue } from "./due";
import { deleteTodo, PRIORITIES, restoreTodos, STAGES, updateTodo, type Priority, type Todo } from "./repo";
import type { TaskData } from "./useTaskData";
import { usePendingDone } from "./completing";
import { handleStageKey, setStage, StageActions, StageIcon, stageLabel } from "./StageActions";
import { contextActions, copyText, separator, toast, type MenuItem } from "../../app/contextMenu";
import { useFocus } from "../focus/FocusContext";
import { sfx } from "../../lib/sfx";
import s from "./TaskCard.module.css";

export interface TaskCardProps {
  task: Todo;
  data: TaskData;
  showTags: boolean;
  onOpen: (id: string) => void;
  hideSubject?: boolean;
  /** Week view: smaller card, no date chip (the column is the date). */
  compact?: boolean;
  /** Set while being dragged (dnd-kit overlay). Hides the quick actions. */
  dragging?: boolean;
  /** Default true: the card is its own tab stop (Enter/Space open it). Pass false when a wrapper owns focus (sortable). */
  focusable?: boolean;
  className?: string;
}

const PRIORITY_WORD: Record<number, string> = { 1: "high", 2: "normal", 3: "low" };

/** 1–3 vertical bars: P1 = 3 filled, P3 = 1. */
export function PriorityBars({ priority }: { priority: number }) {
  // Normal priority is the default and needs no mark: only high and low ones show, so the glyph means something.
  if (priority === 2) return null;
  const filled = 4 - priority;
  const label = `Priority ${priority}, ${PRIORITY_WORD[priority] ?? ""}`.trim();
  return (
    <span className={s.bars} role="img" aria-label={label} title={`P${priority} · ${PRIORITY_WORD[priority] ?? ""}`}>
      {[0, 1, 2].map((i) => <span key={i} className={cx(s.bar, i < filled && s.barOn)} />)}
    </span>
  );
}

/**
 * Accessible name for a card's focusable element. A role="button" wrapper hides its children
 * from screen readers, so the priority, stage, due date and subtasks go into the name.
 */
export function taskAriaLabel(task: Todo, data: TaskData, today = todayKey()): string {
  const parts = [task.title, stageLabel(task.stage), `priority ${task.priority}, ${PRIORITY_WORD[task.priority as Priority]}`];
  const subject = task.subject_id ? data.subjectById[task.subject_id] : undefined;
  if (subject) parts.push(subject.name);
  if (task.due_date) parts.push(`due ${dueLabel(task.due_date, today)}${isOverdue(task.due_date, task.done, today) ? ", overdue" : ""}`);
  const subs = data.subtasks[task.id];
  if (subs?.length) parts.push(`${subs.filter((x) => x.done).length} of ${subs.length} subtasks done`);
  return parts.join(". ");
}

/**
 * Right-click items for a task (TaskCard and Minimal rows). `onDelete` overrides the default
 * delete (soft delete + 5 s undo toast from the context menu provider).
 */
export function taskContextItems(task: Todo, opts: {
  onOpen: (id: string) => void;
  lockIn: (todoId: string) => void;
  onDelete?: (task: Todo) => void;
}): MenuItem[] {
  const remove = opts.onDelete ?? (async (t: Todo) => {
    const ids = await deleteTodo(t.id);
    sfx("whoosh");
    toast(`Deleted “${t.title}”`, { undo: () => void restoreTodos(ids) });
  });
  return [
    { label: "Open", icon: <ArrowUpRight />, shortcut: "Enter", onSelect: () => opts.onOpen(task.id) },
    separator,
    ...STAGES.map((st, i): MenuItem => ({
      label: `Move to ${st.label}`, icon: <StageIcon stage={st.value} size={15} />, shortcut: String(i + 1),
      checked: task.stage === st.value, onSelect: () => setStage(task, st.value, false),
    })),
    {
      label: "Priority", icon: <Flag />,
      submenu: PRIORITIES.map((p): MenuItem => ({
        label: p.label, checked: task.priority === p.value,
        onSelect: () => { if (task.priority !== p.value) return updateTodo(task.id, { priority: p.value }); },
      })),
    },
    separator,
    { label: "Lock in on this", icon: <Target />, disabled: task.done, onSelect: () => opts.lockIn(task.id) },
    { label: "Copy title", icon: <Copy />, onSelect: () => copyText(task.title) },
    separator,
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => remove(task) },
  ];
}

export function TaskCard({ task, data, showTags, onOpen, hideSubject, compact, dragging, focusable = true, className }: TaskCardProps) {
  const subject = task.subject_id ? data.subjectById[task.subject_id] : undefined;
  const tags = showTags ? task.tag_ids.map((id) => data.tagById[id]).filter(Boolean) : [];
  const subs = data.subtasks[task.id];
  const subsDone = subs?.filter((x) => x.done).length ?? 0;
  const hasSubs = !!subs && subs.length > 0;
  const focus = data.focusCounts[task.id] ?? 0;
  const today = todayKey();
  const overdue = isOverdue(task.due_date, task.done, today);
  const dueToday = !task.done && task.due_date === today;
  const showDue = !compact && !!task.due_date;
  const showSubject = !!subject && !hideSubject;
  const { lockIn } = useFocus();
  const completing = usePendingDone(task.id);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(task.id); return; }
    handleStageKey(e, task);
  };

  return (
    <div
      className={cx(s.card, compact && s.compact, dragging && s.dragging, task.done && s.done, className)}
      onClick={() => onOpen(task.id)}
      {...(!dragging ? contextActions(() => taskContextItems(task, { onOpen, lockIn })) : {})}
      {...(focusable && !dragging
        ? { role: "button", tabIndex: 0, onKeyDown, "aria-label": taskAriaLabel(task, data, today), "data-task-focus": task.id, "aria-keyshortcuts": "1 2 3 [ ]" }
        : {})}
    >
      <div className={s.meta}>
        <PriorityBars priority={task.priority} />
        {task.repeat_id && <Repeat size={11} className={s.repeatMark} aria-label="Repeats" />}
        {showSubject && (
          <span className={s.subject} title={subject.name}>
            <ColorDot color={subject.color} />
            <span className={s.subjectName}>{subject.name}</span>
          </span>
        )}
        {dragging && <span className={s.handle} aria-hidden><GripVertical size={13} /></span>}
      </div>
      {!dragging && <StageActions task={task} size={compact ? "sm" : "md"} className={s.actions} />}
      <div className={s.title}><span className="m-strike" data-done={task.done || completing}>{task.title}</span></div>
      {(tags.length > 0 || showDue || hasSubs || focus > 0 || (task.estimate_min ?? 0) > 0) && (
        <div className={s.foot}>
          {tags.map((t) => <Chip key={t.id} color={t.color} className={s.tag}>#{t.name}</Chip>)}
          {showDue && (
            <span className={cx(s.due, overdue && s.overdue, dueToday && s.today)} title={overdue ? "Overdue" : "Due"}>
              {dueLabel(task.due_date!, today)}
            </span>
          )}
          {(task.estimate_min ?? 0) > 0 && (
            <span className={s.stat} title={`Estimated ${task.estimate_min} min`}>
              {task.estimate_min! >= 60
                ? `${Math.floor(task.estimate_min! / 60)}h${task.estimate_min! % 60 ? ` ${task.estimate_min! % 60}m` : ""}`
                : `${task.estimate_min}m`}
            </span>
          )}
          {hasSubs && (
            <span className={cx(s.stat, subsDone === subs.length && s.statDone)} title={`${subsDone} of ${subs.length} subtasks done`}>
              <ListChecks size={12} aria-hidden />
              {subsDone}/{subs.length}
              <span className={s.subBar} aria-hidden><span style={{ width: `${(subsDone / subs.length) * 100}%` }} /></span>
            </span>
          )}
          {focus > 0 && (
            <span className={s.stat} title={`${focus} focus session${focus === 1 ? "" : "s"}`}>
              <Timer size={12} aria-hidden />{focus}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
