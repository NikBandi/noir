/** One hook feeding every Todos view: tasks (+ subtasks, tags), subjects, tags, focus counts. Reloads on any change. */
import { useMemo } from "react";
import { focusCounts, listTodos, type Todo } from "./repo";
import { listSubjects, listTags, type Subject, type Tag } from "./subjects";
import { useTodosQuery } from "./useTodos";

export interface TaskData {
  /** Top-level tasks (parent_id null), all stages, sorted by priority then sort_order. */
  tasks: Todo[];
  /** Subtasks keyed by parent id, in sort order. */
  subtasks: Record<string, Todo[]>;
  subjects: Subject[];
  tags: Tag[];
  subjectById: Record<string, Subject>;
  tagById: Record<string, Tag>;
  focusCounts: Record<string, number>;
  loading: boolean;
  reload: () => Promise<void>;
}

export function useTaskData(): TaskData {
  const q = useTodosQuery(async () => {
    const [todos, subjects, tags, counts] = await Promise.all([
      listTodos(), listSubjects(), listTags(), focusCounts().catch(() => ({}) as Record<string, number>),
    ]);
    return { todos, subjects, tags, counts };
  }, [], "taskData");
  return useMemo(() => {
    const todos = q.data?.todos ?? [];
    const tasks = todos.filter((t) => !t.parent_id).sort((a, b) => a.priority - b.priority || a.sort_order - b.sort_order);
    const subtasks: Record<string, Todo[]> = {};
    for (const t of todos) if (t.parent_id) (subtasks[t.parent_id] ??= []).push(t);
    const subjects = q.data?.subjects ?? [];
    const tags = q.data?.tags ?? [];
    return {
      tasks, subtasks, subjects, tags,
      subjectById: Object.fromEntries(subjects.map((s) => [s.id, s])),
      tagById: Object.fromEntries(tags.map((t) => [t.id, t])),
      focusCounts: q.data?.counts ?? {},
      loading: q.loading,
      reload: q.reload,
    };
  }, [q.data, q.loading, q.reload]);
}
