/** Types and small pieces shared by the calendar views. */
import type { MouseEvent as ReactMouseEvent } from "react";
import { Checkbox, ColorDot, cx } from "../../components/ui";
import { chipStyle } from "../../lib/palette";
import { Repeat } from "lucide-react";
import type { Todo } from "../todos/repo";
import { isPlanned } from "../todos/planned";
import type { Subject } from "../todos/subjects";
import type { CalEvent } from "./events";
import type { CalendarRow } from "./sync/store";
import s from "./Calendar.module.css";

/** An unsaved event being created (quick editor / full editor). */
export interface Draft {
  start_at: number;
  end_at: number;
  all_day: boolean;
  title?: string;
  subject_id?: string | null;
  todo_id?: string | null;
  /** "noir" or a `calendars.id`; unset means the default calendar. */
  calendar_id?: string | null;
}

/** Ghost shown while an unscheduled task is dragged over the time grid. */
export interface TaskPreview { start_at: number; end_at: number; title?: string }

export interface CalViewProps {
  days: Date[];
  /** Bumped by the page to ask the time grid to glide to the current time (0 = never asked). */
  scrollToNow?: number;
  /** Land on the current time without gliding (the saved view arriving as the page opens). */
  scrollToNowInstant?: boolean;
  events: CalEvent[];
  /** Todos with a due date (already filtered by subject). */
  tasks: Todo[];
  subjectById: Record<string, Subject>;
  todoById: Record<string, Todo>;
  /** Connected calendars (Google / Outlook), for colors and read-only checks. */
  calendarById: Record<string, CalendarRow>;
  /** False for events in read-only calendars: no drag, resize or delete. */
  canEdit: (ev: CalEvent) => boolean;
  selectedId: string | null;
  draft: Draft | null;
  taskPreview: TaskPreview | null;
  /** Date cell currently targeted by a task drag ('YYYY-MM-DD'). */
  dropDateKey: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (ev: CalEvent) => void;
  onDraft: (d: Draft | null) => void;
  onChangeTime: (ev: CalEvent, start: number, end: number) => void;
  onToggleTask: (t: Todo) => void;
  /** Jump to a day in Day view. */
  onPickDay: (d: Date) => void;
}

/** Marker color: the event's subject, else its calendar's color. */
export function eventColor(ev: CalEvent, subjectById: Record<string, Subject>, calendarById: Record<string, CalendarRow>): string | undefined {
  return subjectById[ev.subject_id ?? ""]?.color ?? (ev.calendar_id ? calendarById[ev.calendar_id]?.color : undefined);
}

export function AllDayEventChip({ ev, color, selected, onClick, onDoubleClick, compact }: {
  ev: CalEvent; color?: string; selected: boolean; compact?: boolean;
  onClick: () => void; onDoubleClick?: () => void;
}) {
  return (
    <button type="button" className={cx(s.adChip, selected && s.selected, compact && s.compact)} data-source={ev.source}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e: ReactMouseEvent) => { e.stopPropagation(); onClick(); }}
      onDoubleClick={(e) => { e.stopPropagation(); onDoubleClick?.(); }}
      title={ev.title || "(No title)"}>
      <span className={s.evBar} style={chipStyle(color)} data-none={!color || undefined} />
      <span className={s.ellipsis}>{ev.title || "(No title)"}</span>
    </button>
  );
}

export function TaskChip({ todo, color, onToggle, compact }: { todo: Todo; color?: string; onToggle: () => void; compact?: boolean }) {
  const planned = isPlanned(todo);
  return (
    <div className={cx(s.taskChip, todo.done && s.taskDone, planned && s.taskPlanned, compact && s.compact)}
      title={planned ? `${todo.title} · repeats, can be ticked on the day` : `Task: ${todo.title}`}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <Checkbox checked={todo.done} onChange={onToggle} disabled={planned}
        label={todo.done ? `Reopen ${todo.title}` : `Complete ${todo.title}`} className={s.taskCheck} />
      {color && <ColorDot color={color} />}
      <span className={s.ellipsis}>{todo.title}</span>
      {todo.repeat_id && <Repeat size={11} className={s.taskRepeat} aria-label="Repeats" />}
    </div>
  );
}
