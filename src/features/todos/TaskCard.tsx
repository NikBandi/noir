/**
 * Shared card used by Lanes, Board and Week views.
 * Shows: priority bars, title, subject dot (unless hideSubject), tag chips (if showTags), due chip, subtask progress, focus count.
 */
import type { KeyboardEvent } from "react";
import { GripVertical } from "lucide-react";
import { Chip, ColorDot, cx } from "../../components/ui";
import { todayKey } from "../../lib/dates";
import { dueLabel, isOverdue } from "./due";
import type { Todo } from "./repo";
import type { TaskData } from "./useTaskData";
import s from "./TaskCard.module.css";

export interface TaskCardProps {
  task: Todo;
  data: TaskData;
  showTags: boolean;
  onOpen: (id: string) => void;
  hideSubject?: boolean;
  /** Week view: show the due/scheduled time line instead of the date chip. */
  compact?: boolean;
  /** Set while being dragged (dnd-kit overlay). */
  dragging?: boolean;
  /** Default true: the card is its own tab stop (Enter/Space open it). Pass false when a wrapper owns focus (sortable). */
  focusable?: boolean;
  className?: string;
}

/** 1–3 vertical bars: P1 = 3 filled, P3 = 1. */
export function PriorityBars({ priority }: { priority: number }) {
  const filled = 4 - priority;
  return (
    <span className={s.bars} role="img" aria-label={`Priority ${priority}`} title={`P${priority}`}>
      {[0, 1, 2].map((i) => <span key={i} className={cx(s.bar, i < filled && s.barOn)} />)}
    </span>
  );
}

export function TaskCard({ task, data, showTags, onOpen, hideSubject, compact, dragging, focusable = true, className }: TaskCardProps) {
  const subject = task.subject_id ? data.subjectById[task.subject_id] : undefined;
  const tags = showTags ? task.tag_ids.map((id) => data.tagById[id]).filter(Boolean) : [];
  const subs = data.subtasks[task.id];
  const subsDone = subs?.filter((x) => x.done).length ?? 0;
  const focus = data.focusCounts[task.id] ?? 0;
  const today = todayKey();
  const overdue = isOverdue(task.due_date, task.done, today);
  const dueToday = !task.done && task.due_date === today;
  const showDue = !compact && !!task.due_date;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(task.id); }
  };

  return (
    <div
      className={cx(s.card, compact && s.compact, dragging && s.dragging, task.done && s.done, className)}
      onClick={() => onOpen(task.id)}
      {...(focusable ? { role: "button", tabIndex: 0, onKeyDown, "aria-label": task.title } : {})}
    >
      <div className={s.meta}>
        <PriorityBars priority={task.priority} />
        {subject && !hideSubject && (
          <span className={s.subject}><ColorDot color={subject.color} />{subject.name}</span>
        )}
        <span className={s.handle} aria-hidden><GripVertical size={13} /></span>
      </div>
      <div className={s.title}>{task.title}</div>
      {(tags.length > 0 || showDue || subs || focus > 0) && (
        <div className={s.foot}>
          {tags.map((t) => <Chip key={t.id} color={t.color} className={s.tag}>#{t.name}</Chip>)}
          {showDue && (
            <span className={cx(s.due, overdue && s.overdue, dueToday && s.today)} title={overdue ? "Overdue" : "Due"}>
              {dueLabel(task.due_date!, today)}
            </span>
          )}
          {subs && <span className={s.stat} title="Subtasks done">{subsDone}/{subs.length}</span>}
          {focus > 0 && <span className={s.stat} title="Focus sessions">◷ {focus}</span>}
        </div>
      )}
    </div>
  );
}
