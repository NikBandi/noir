/**
 * STUB — shared card used by Lanes, Board and Week views. Owned by the Lanes/Board agent. Keep the props API.
 * Shows: priority bars, title, subject dot (unless hideSubject), tag chips (if showTags), due chip, subtask progress, focus count.
 */
import type { Todo } from "./repo";
import type { TaskData } from "./useTaskData";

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
}

export function TaskCard({ task, onOpen }: TaskCardProps) {
  return <div onClick={() => onOpen(task.id)}>{task.title}</div>;
}
