/**
 * Todos data layer. Every mutation bumps `updated_at` and notifies subscribers (see `onTodosChanged`),
 * so the Todos page and the Today screen stay in sync without sharing state.
 */
import { bool, db, newId, now } from "../../lib/db";

export interface Todo {
  id: string;
  title: string;
  notes: string;
  done: boolean;
  done_at: number | null;
  /** 'YYYY-MM-DD' local date, or null. */
  due_date: string | null;
  parent_id: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

type TodoPatch = Partial<Pick<Todo, "title" | "notes" | "due_date" | "parent_id" | "sort_order">>;

interface TodoDbRow extends Omit<Todo, "done"> { done: number }

const COLS = "id, title, notes, done, done_at, due_date, parent_id, sort_order, created_at, updated_at";
const toTodo = (r: TodoDbRow): Todo => ({ ...r, done: bool(r.done), notes: r.notes ?? "" });

// ---- change notifications -------------------------------------------------------------------------

const listeners = new Set<() => void>();
/** Subscribe to any todo mutation. Returns the unsubscribe function. */
export function onTodosChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
/** Tell subscribers that todos (or their focus counts) changed. Mutations here call it themselves. */
export function emitTodosChanged() { listeners.forEach((fn) => fn()); }

// ---- queries ---------------------------------------------------------------------------------------

/** All live todos, parents and subtodos alike, in sort order. */
export async function listTodos(): Promise<Todo[]> {
  const d = await db();
  const rows = await d.select<TodoDbRow[]>(
    `SELECT ${COLS} FROM todos WHERE deleted_at IS NULL ORDER BY sort_order, created_at`);
  return rows.map(toTodo);
}

/** Todos (any level) due on `dateKey`, open ones first. */
export async function listTodosDueOn(dateKey: string): Promise<Todo[]> {
  const d = await db();
  const rows = await d.select<TodoDbRow[]>(
    `SELECT ${COLS} FROM todos WHERE deleted_at IS NULL AND due_date = $1 ORDER BY done, sort_order, created_at`, [dateKey]);
  return rows.map(toTodo);
}

/** Open todos (any level) due before `todayKey`, oldest first. */
export async function listOverdue(todayKey: string): Promise<Todo[]> {
  const d = await db();
  const rows = await d.select<TodoDbRow[]>(
    `SELECT ${COLS} FROM todos WHERE deleted_at IS NULL AND done = 0 AND due_date IS NOT NULL AND due_date < $1
     ORDER BY due_date, sort_order, created_at`, [todayKey]);
  return rows.map(toTodo);
}

export async function getTodo(id: string): Promise<Todo | null> {
  const d = await db();
  const rows = await d.select<TodoDbRow[]>(`SELECT ${COLS} FROM todos WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return rows[0] ? toTodo(rows[0]) : null;
}

/** Completed focus sessions per todo: { [todoId]: count }. */
export async function focusCounts(): Promise<Record<string, number>> {
  const d = await db();
  const rows = await d.select<{ todo_id: string; n: number }[]>(
    `SELECT todo_id, COUNT(*) AS n FROM focus_sessions
     WHERE todo_id IS NOT NULL AND completed = 1 AND kind = 'focus' AND deleted_at IS NULL
     GROUP BY todo_id`);
  const out: Record<string, number> = {};
  for (const r of rows) out[r.todo_id] = Number(r.n);
  return out;
}

/** Completed focus sessions for one todo. */
export async function focusCountFor(todoId: string): Promise<number> {
  const d = await db();
  const rows = await d.select<{ n: number }[]>(
    `SELECT COUNT(*) AS n FROM focus_sessions
     WHERE todo_id = $1 AND completed = 1 AND kind = 'focus' AND deleted_at IS NULL`, [todoId]);
  return Number(rows[0]?.n ?? 0);
}

// ---- mutations -------------------------------------------------------------------------------------

export async function createTodo(input: { title: string; parentId?: string | null; dueDate?: string | null; notes?: string }): Promise<Todo> {
  const d = await db();
  const parentId = input.parentId ?? null;
  const max = await d.select<{ m: number | null }[]>(
    parentId
      ? "SELECT MAX(sort_order) AS m FROM todos WHERE deleted_at IS NULL AND parent_id = $1"
      : "SELECT MAX(sort_order) AS m FROM todos WHERE deleted_at IS NULL AND parent_id IS NULL",
    parentId ? [parentId] : []);
  const t = now();
  const todo: Todo = {
    id: newId(), title: input.title.trim(), notes: input.notes ?? "", done: false, done_at: null,
    due_date: input.dueDate ?? null, parent_id: parentId, sort_order: (max[0]?.m ?? 0) + 1, created_at: t, updated_at: t,
  };
  await d.execute(
    `INSERT INTO todos (id, title, notes, done, done_at, due_date, parent_id, sort_order, created_at, updated_at)
     VALUES ($1, $2, $3, 0, NULL, $4, $5, $6, $7, $8)`,
    [todo.id, todo.title, todo.notes, todo.due_date, todo.parent_id, todo.sort_order, t, t]);
  emitTodosChanged();
  return todo;
}

export async function updateTodo(id: string, patch: TodoPatch): Promise<void> {
  const keys = (Object.keys(patch) as (keyof TodoPatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  const d = await db();
  const sets = keys.map((k, i) => `${k} = $${i + 1}`);
  const vals: unknown[] = keys.map((k) => (k === "title" ? String(patch[k]).trim() : patch[k]));
  vals.push(now(), id);
  await d.execute(`UPDATE todos SET ${sets.join(", ")}, updated_at = $${keys.length + 1} WHERE id = $${keys.length + 2}`, vals);
  emitTodosChanged();
}

export async function setTodoDone(id: string, done: boolean): Promise<void> {
  const d = await db();
  const t = now();
  await d.execute("UPDATE todos SET done = $1, done_at = $2, updated_at = $3 WHERE id = $4", [done ? 1 : 0, done ? t : null, t, id]);
  emitTodosChanged();
}

/** Persist many sort orders at once (after a drag). */
export async function setSortOrders(orders: { id: string; sort_order: number }[]): Promise<void> {
  if (!orders.length) return;
  const d = await db();
  const t = now();
  for (const o of orders) await d.execute("UPDATE todos SET sort_order = $1, updated_at = $2 WHERE id = $3", [o.sort_order, t, o.id]);
  emitTodosChanged();
}

/** Soft-delete a todo and its live subtodos. Returns every id it deleted, for `restoreTodos`. */
export async function deleteTodo(id: string): Promise<string[]> {
  const d = await db();
  const kids = await d.select<{ id: string }[]>("SELECT id FROM todos WHERE parent_id = $1 AND deleted_at IS NULL", [id]);
  const ids = [id, ...kids.map((k) => k.id)];
  const t = now();
  for (const x of ids) await d.execute("UPDATE todos SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, x]);
  emitTodosChanged();
  return ids;
}

/** Undo a delete. */
export async function restoreTodos(ids: string[]): Promise<void> {
  const d = await db();
  const t = now();
  for (const x of ids) await d.execute("UPDATE todos SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [t, x]);
  emitTodosChanged();
}
