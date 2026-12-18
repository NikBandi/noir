/** STUB — Kanban-4 style side panel. Owned by the Week/Minimal/Detail agent. Keep the props API. */
import type { TaskData } from "./useTaskData";

export interface DetailPanelProps {
  taskId: string | null;
  data: TaskData;
  onClose: () => void;
}

export function DetailPanel({ taskId, onClose }: DetailPanelProps) {
  if (!taskId) return null;
  return <aside onClick={onClose}>{taskId}</aside>;
}
