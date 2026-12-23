/**
 * Todos data layer. Every mutation bumps `updated_at` and notifies subscribers (see `onTodosChanged`),
 * so the Todos page and the Today screen stay in sync without sharing state.
 */
import { bool, db, newId, now } from "../../lib/db";
import { todayKey } from "../../lib/dates";
import { alarmDismiss } from "../../lib/native";
import { syncAlarms } from "../alarms/api";
import { deleteEvent, restoreEvent } from "../calendar/events";

export type Stage = "todo" | "doing" | "done";
/** 1 = most important, 3 = least. */
export type Priority = 1 | 2 | 3;
export const STAGES: { value: Stage; label: string }[] = [
  { value: "todo", label: "To do" }, { value: "doing", label: "In progress" }, { value: "done", label: "Done" },
];
export const PRIORITIES: { value: Priority; label: string }[] = [
  { value: 1, label: "P1 · High" }, { value: 2, label: "P2 · Normal" }, { value: 3, label: "P3 · Low" },
];

export interface Todo {
  id: string;
  title: string;
  /** The task description (detail panel). Column name kept from v1. */
  notes: string;
  /** Kept in sync with `done` by every mutation here: stage 'done' <=> done = true. */
  stage: Stage;
  priority: Priority;
  subject_id: string | null;
  /** Filled by listTodos/getTodo from todo_tags. */
  tag_ids: string[];
  done: boolean;
  done_at: number | null;
  /** 'YYYY-MM-DD' local date, or null. */
  due_date: string | null;
  parent_id: string | null;
  /** Set on a repeating task's daily copy: the todo_repeats template it came from. */
  repeat_id: string | null;
  /** The day a repeat copy was made for; stays put when the copy is moved, so that day isn't made twice. */
  repeat_day?: string | null;
  /** Estimated minutes to complete this task, or null. */
  estimate_min?: number | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export type TodoPatch = Partial<Pick<Todo, "title" | "notes" | "due_date" | "parent_id" | "sort_order" | "stage" | "priority" | "subject_id" | "estimate_min">>;

interface TodoDbRow extends Omit<Todo, "done" | "tag_ids"> { done: number }

const COLS = "id, title, notes, done, done_at, due_date, parent_id, repeat_id, repeat_day, estimate_min, sort_order, stage, priority, subject_id, created_at, updated_at";
const toTodo = (r: TodoDbRow, tags: Record<string, string[]> = {}): Todo => ({
  ...r, done: bool(r.done), notes: r.notes ?? "", priority: Number(r.priority) as Priority,
  estimate_min: r.estimate_min == null ? null : Number(r.estimate_min),
  tag_ids: tags[r.id] ?? [],
});

async function tagMap(): Promise<Record<string, string[]>> {
  const rows = await (await db()).select<{ todo_id: string; tag_id: string }[]>(
    "SELECT tt.todo_id, tt.tag_id FROM todo_tags tt JOIN tags t ON t.id = tt.tag_id WHERE t.deleted_at IS NULL");
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.todo_id] ??= []).push(r.tag_id);
  return out;
}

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
  const tags = await tagMap();
  return rows.map((r) => toTodo(r, tags));
}

/** Todos (any level) due on `dateKey`, open ones first. */
export async function listTodosDueOn(dateKey: string): Promise<Todo[]> {
  const d = await db();
  const rows = await d.select<TodoDbRow[]>(
    `SELECT ${COLS} FROM todos WHERE deleted_at IS NULL AND due_date = $1 ORDER BY done, priority, sort_order, created_at`, [dateKey]);
  const tags = await tagMap();
  return rows.map((r) => toTodo(r, tags));
}

export async function getTodo(id: string): Promise<Todo | null> {
  const d = await db();
  const rows = await d.select<TodoDbRow[]>(`SELECT ${COLS} FROM todos WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!rows[0]) return null;
  const tagRows = await d.select<{ tag_id: string }[]>("SELECT tag_id FROM todo_tags WHERE todo_id = $1", [id]);
  return toTodo(rows[0], { [id]: tagRows.map((r) => r.tag_id) });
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

// ---- mutations -------------------------------------------------------------------------------------

export interface TodoInput {
  title: string; parentId?: string | null; dueDate?: string | null; notes?: string;
  stage?: Stage; priority?: Priority; subjectId?: string | null; tagIds?: string[];
  estimateMin?: number | null;
  /** Links a repeating task's daily copy to its template (repeats.ts). */
  repeatId?: string | null;
}

export async function createTodo(input: TodoInput): Promise<Todo> {
  const d = await db();
  const parentId = input.parentId ?? null;
  const max = await d.select<{ m: number | null }[]>(
    parentId
      ? "SELECT MAX(sort_order) AS m FROM todos WHERE deleted_at IS NULL AND parent_id = $1"
      : "SELECT MAX(sort_order) AS m FROM todos WHERE deleted_at IS NULL AND parent_id IS NULL",
    parentId ? [parentId] : []);
  const t = now();
  const stage = input.stage ?? "todo";
  const todo: Todo = {
    id: newId(), title: input.title.trim(), notes: input.notes ?? "", done: stage === "done", done_at: stage === "done" ? t : null,
    due_date: input.dueDate ?? null, parent_id: parentId, repeat_id: input.repeatId ?? null, repeat_day: input.repeatId ? input.dueDate ?? null : null,
    estimate_min: input.estimateMin ?? null,
    sort_order: (max[0]?.m ?? 0) + 1, created_at: t, updated_at: t,
    stage, priority: input.priority ?? 2, subject_id: input.subjectId ?? null, tag_ids: input.tagIds ?? [],
  };
  await d.execute(
    `INSERT INTO todos (id, title, notes, done, done_at, due_date, parent_id, sort_order, stage, priority, subject_id, created_at, updated_at, repeat_id, repeat_day, estimate_min)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13, $14, $15)`,
    [todo.id, todo.title, todo.notes, todo.done ? 1 : 0, todo.done_at, todo.due_date, todo.parent_id, todo.sort_order,
     todo.stage, todo.priority, todo.subject_id, t, todo.repeat_id, todo.repeat_day ?? null, todo.estimate_min ?? null]);
  for (const tag of todo.tag_ids) await d.execute("INSERT OR IGNORE INTO todo_tags (todo_id, tag_id) VALUES ($1, $2)", [todo.id, tag]);
  if (!parentId) await logActivity(todo.id, "created");
  emitTodosChanged();
  return todo;
}

/**
 * Patch a todo. Setting `stage` also sets done/done_at (and vice versa via setTodoDone),
 * and stage/subject/priority changes are written to the activity log.
 */
export async function updateTodo(id: string, patch: TodoPatch): Promise<void> {
  const keys = (Object.keys(patch) as (keyof TodoPatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  const d = await db();
  const t = now();
  const before = await getTodo(id);
  const sets = keys.map((k, i) => `${k} = $${i + 1}`);
  const vals: unknown[] = keys.map((k) => (k === "title" ? String(patch[k]).trim() : patch[k]));
  if (patch.stage !== undefined) {
    const done = patch.stage === "done";
    sets.push(`done = $${vals.length + 1}`, `done_at = $${vals.length + 2}`);
    vals.push(done ? 1 : 0, done ? (before?.done ? before.done_at : t) : null);
  }
  vals.push(t, id);
  await d.execute(`UPDATE todos SET ${sets.join(", ")}, updated_at = $${vals.length - 1} WHERE id = $${vals.length}`, vals);
  // A repeating task's copy carries edits to its template, so the next day's copy matches.
  if (before?.repeat_id) {
    const tpl = (["title", "notes", "priority", "subject_id"] as const).filter((k) => patch[k] !== undefined);
    if (tpl.length) {
      await d.execute(`UPDATE todo_repeats SET ${tpl.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = $${tpl.length + 1} WHERE id = $${tpl.length + 2}`,
        [...tpl.map((k) => (k === "title" ? String(patch[k]).trim() : patch[k])), t, before.repeat_id]);
    }
  }
  // A copy reopened or re-dated onto a past day is the user's now: unlink it so the missed-day sweep never deletes it.
  // A copy moved to No date stays linked: its repeat_day still covers its day, so no second copy is made.
  if (before?.repeat_id) {
    const due = patch.due_date !== undefined ? patch.due_date : before.due_date;
    const done = patch.stage !== undefined ? patch.stage === "done" : before.done;
    if (!done && due && due < todayKey()) await d.execute("UPDATE todos SET repeat_id = NULL WHERE id = $1", [id]);
  }
  // Keep the task's reminders in step from every screen, not only while its detail panel is open:
  // they follow the due date and title, stop when the task is done and come back when it's reopened.
  if (before) {
    const ups: string[] = [], args: unknown[] = [];
    if (patch.due_date && patch.due_date !== before.due_date) { ups.push(`date = $${args.length + 1}`); args.push(patch.due_date); }
    if (patch.title !== undefined && String(patch.title).trim() !== before.title) { ups.push(`label = $${args.length + 1}`); args.push(String(patch.title).trim()); }
    const nowDone = patch.stage !== undefined ? patch.stage === "done" : undefined;
    // No date means no day to ring on, so the reminder is switched off.
    const undated = patch.due_date === null && before.due_date !== null;
    if (undated) { ups.push(`enabled = $${args.length + 1}`); args.push(0); }
    else if (nowDone !== undefined && nowDone !== !!before.done) { ups.push(`enabled = $${args.length + 1}`); args.push(nowDone ? 0 : 1); }
    if (ups.length) {
      const linked = await d.select<{ id: string }[]>("SELECT id FROM alarms WHERE todo_id = $1 AND deleted_at IS NULL", [id]);
      if (linked.length) {
        await d.execute(`UPDATE alarms SET ${ups.join(", ")}, updated_at = $${args.length + 1} WHERE todo_id = $${args.length + 2} AND deleted_at IS NULL`,
          [...args, t, id]);
        await syncAlarms();
        if (nowDone || undated) for (const a of linked) await alarmDismiss(a.id).catch(() => {});
      }
    }
  }
  if (before && !before.parent_id) {
    if (patch.stage && patch.stage !== before.stage) await logActivity(id, "stage", patch.stage);
    if (patch.subject_id !== undefined && patch.subject_id !== before.subject_id) await logActivity(id, "subject", patch.subject_id ?? "");
    if (patch.priority && patch.priority !== before.priority) await logActivity(id, "priority", String(patch.priority));
  }
  emitTodosChanged();
}

/** Check/uncheck. Done → stage 'done'; undone → back to 'todo'. */
export async function setTodoDone(id: string, done: boolean): Promise<void> {
  await updateTodo(id, { stage: done ? "done" : "todo" });
}

// ---- tags on todos ----------------------------------------------------------------------------------

export async function setTodoTags(todoId: string, tagIds: string[]): Promise<void> {
  const d = await db();
  await d.execute("DELETE FROM todo_tags WHERE todo_id = $1", [todoId]);
  for (const tag of tagIds) await d.execute("INSERT OR IGNORE INTO todo_tags (todo_id, tag_id) VALUES ($1, $2)", [todoId, tag]);
  await d.execute("UPDATE todos SET updated_at = $1 WHERE id = $2", [now(), todoId]);
  emitTodosChanged();
}

/** Add one tag to a todo (no-op if it already has it). Safe against rapid repeats. */
export async function addTodoTag(todoId: string, tagId: string): Promise<void> {
  const d = await db();
  await d.execute("INSERT OR IGNORE INTO todo_tags (todo_id, tag_id) VALUES ($1, $2)", [todoId, tagId]);
  await d.execute("UPDATE todos SET updated_at = $1 WHERE id = $2", [now(), todoId]);
  emitTodosChanged();
}

/** Remove one tag from a todo. A single DELETE, so quick successive edits can't resurrect or drop other tags. */
export async function removeTodoTag(todoId: string, tagId: string): Promise<void> {
  const d = await db();
  await d.execute("DELETE FROM todo_tags WHERE todo_id = $1 AND tag_id = $2", [todoId, tagId]);
  await d.execute("UPDATE todos SET updated_at = $1 WHERE id = $2", [now(), todoId]);
  emitTodosChanged();
}

// ---- activity log -----------------------------------------------------------------------------------

/** kind: created | stage | subject | priority | focus | note. detail: new value / free text. */
export interface Activity { id: string; todo_id: string; kind: string; detail: string; created_at: number }

export async function logActivity(todoId: string, kind: string, detail = ""): Promise<void> {
  await (await db()).execute("INSERT INTO todo_activity (id, todo_id, kind, detail, created_at) VALUES ($1, $2, $3, $4, $5)",
    [newId(), todoId, kind, detail, now()]);
}

export async function listActivity(todoId: string): Promise<Activity[]> {
  return (await db()).select<Activity[]>("SELECT * FROM todo_activity WHERE todo_id = $1 ORDER BY created_at DESC", [todoId]);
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
  // Their reminders go too, stamped with the same time so restoreTodos brings back exactly these.
  const inIds = (from: number) => ids.map((_, i) => `$${i + from}`).join(",");
  const alarms = await d.select<{ id: string }[]>(
    `SELECT id FROM alarms WHERE deleted_at IS NULL AND todo_id IN (${inIds(1)})`, ids);
  if (alarms.length) {
    await d.execute(`UPDATE alarms SET deleted_at = $1, updated_at = $1 WHERE deleted_at IS NULL AND todo_id IN (${inIds(2)})`, [t, ...ids]);
    await syncAlarms();
    for (const a of alarms) await alarmDismiss(a.id).catch(() => {});
  }
  // Its calendar time blocks go with it, through the events API so Google/Outlook copies are deleted too.
  const blocks = await d.select<{ id: string }[]>(`SELECT id FROM events WHERE deleted_at IS NULL AND todo_id IN (${inIds(1)})`, ids);
  for (const b of blocks) await deleteEvent(b.id);
  emitTodosChanged();
  return ids;
}

/** Undo a delete. */
export async function restoreTodos(ids: string[]): Promise<void> {
  const d = await db();
  const t = now();
  let alarms = 0;
  for (const x of ids) {
    // Restore the reminders deleteTodo removed alongside this todo (same deleted_at stamp).
    const r = await d.execute(
      `UPDATE alarms SET deleted_at = NULL, updated_at = $1
       WHERE todo_id = $2 AND deleted_at IS NOT NULL AND deleted_at = (SELECT deleted_at FROM todos WHERE id = $2)`, [t, x]);
    alarms += r.rowsAffected;
    // The time blocks deleteTodo removed with it: deleted at, or just after, the todo's own stamp.
    const blocks = await d.select<{ id: string }[]>(
      `SELECT e.id FROM events e JOIN todos td ON td.id = e.todo_id
       WHERE e.todo_id = $1 AND e.deleted_at IS NOT NULL AND e.deleted_at BETWEEN td.deleted_at AND td.deleted_at + 10000`, [x]);
    for (const b of blocks) await restoreEvent(b.id);
    await d.execute("UPDATE todos SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [t, x]);
  }
  if (alarms) await syncAlarms();
  emitTodosChanged();
}
