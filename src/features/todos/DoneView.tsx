/** STUB — the Done tab: every completed task. Owned by the Week/Minimal/Detail agent. */
import type { TaskData } from "./useTaskData";

export interface DoneViewProps { data: TaskData; subjectFilter: string | null; onOpen: (id: string) => void }

export function DoneView({ data }: DoneViewProps) {
  return <div>{data.tasks.filter((t) => t.stage === "done").length} done</div>;
}
