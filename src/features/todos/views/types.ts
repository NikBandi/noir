import type { Todo } from "../repo";
import type { TaskData } from "../useTaskData";

export type TodoView = "lanes" | "board" | "week" | "minimal";
export type GroupBy = "stage" | "subject" | "priority";

/** Props every view receives from TodosPage. Views create/move tasks through repo.ts directly. */
export interface ViewProps {
  data: TaskData;
  /** Active (stage != done) top-level tasks after subject/tag filters. Board/Lanes may also show the Done column from data.tasks. */
  tasks: Todo[];
  showTags: boolean;
  /** Open the detail side panel. */
  onOpen: (id: string) => void;
  /** Subject currently filtered to (new tasks default to it), or null for All. */
  subjectFilter: string | null;
}
