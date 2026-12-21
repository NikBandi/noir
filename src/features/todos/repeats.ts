/**
 * Repeating tasks: templates in todo_repeats, and the daily copies made from them.
 * Each day a template lands on (repeatRule.occursOn) gets one ordinary todo, due that day, linked by repeat_id.
 * A copy left unfinished on a past day is removed, so a missed day simply disappears; finished ones stay as history.
 */
import { db, newId, now } from "../../lib/db";
import { todayKey } from "../../lib/dates";
import { createTodo, deleteTodo, emitTodosChanged, type Priority, type Todo } from "./repo";
import { occursOn, type RepeatFreq, type RepeatRule } from "./repeatRule";

export interface Repeat extends RepeatRule {
  id: string;
  title: string;
  notes: string;
  priority: Priority;
  subject_id: string | null;
}

interface RepeatRow { id: string; title: string; notes: string; priority: number; subject_id: string | null; freq: RepeatFreq; days: string; anchor: string }

const toRepeat = (r: RepeatRow): Repeat => {
  let days: number[] = [];
  try { days = (JSON.parse(r.days) as unknown[]).filter((n): n is number => typeof n === "number"); } catch { /* malformed: none */ }
  return { ...r, priority: Number(r.priority) as Priority, days };
};

export async function listRepeats(): Promise<Repeat[]> {
  const rows = await (await db()).select<RepeatRow[]>(
    "SELECT id, title, notes, priority, subject_id, freq, days, anchor FROM todo_repeats WHERE deleted_at IS NULL");
  return rows.map(toRepeat);
}

export async function getRepeat(id: string): Promise<Repeat | null> {
  const rows = await (await db()).select<RepeatRow[]>(
    "SELECT id, title, notes, priority, subject_id, freq, days, anchor FROM todo_repeats WHERE id = $1 AND deleted_at IS NULL", [id]);
  return rows[0] ? toRepeat(rows[0]) : null;
}

/**
 * Make `task` repeat by `rule`, or stop it repeating (rule null). The task itself becomes (or stays) the copy for its
 * due date; the template takes its title, description, priority and subject. Stopping keeps the task as a normal one.
 */
export function setTaskRepeat(task: Todo, rule: RepeatRule | null): Promise<void> {
  // Serialized, and the link is re-read from the database: rapid clicks must not each create a template.
  const run = () => applyRepeat(task.id, rule);
  saving = saving.then(run, run);
  return saving;
}
let saving: Promise<void> = Promise.resolve();

async function applyRepeat(taskId: string, rule: RepeatRule | null): Promise<void> {
  const d = await db();
  const cur = (await d.select<{ repeat_id: string | null }[]>("SELECT repeat_id FROM todos WHERE id = $1", [taskId]))[0];
  if (!cur) return;
  const task = { id: taskId, repeat_id: cur.repeat_id };
  const t = now();
  if (!rule) {
    if (task.repeat_id) {
      // Every copy goes back to being a plain task, so none is swept later or keeps the repeat mark.
      await d.execute("UPDATE todo_repeats SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, task.repeat_id]);
      await d.execute("UPDATE todos SET repeat_id = NULL, updated_at = $1 WHERE repeat_id = $2", [t, task.repeat_id]);
    }
    emitTodosChanged();
    return;
  }
  const days = JSON.stringify(rule.days);
  if (task.repeat_id && (await getRepeat(task.repeat_id))) {
    await d.execute("UPDATE todo_repeats SET freq = $1, days = $2, anchor = $3, updated_at = $4 WHERE id = $5",
      [rule.freq, days, rule.anchor, t, task.repeat_id]);
  } else {
    const id = newId();
    const full = (await d.select<{ title: string; notes: string; priority: number; subject_id: string | null }[]>(
      "SELECT title, notes, priority, subject_id FROM todos WHERE id = $1", [taskId]))[0];
    await d.execute(
      `INSERT INTO todo_repeats (id, title, notes, priority, subject_id, freq, days, anchor, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
      [id, full.title, full.notes ?? "", full.priority, full.subject_id, rule.freq, days, rule.anchor, t]);
    // The task becomes the copy for the anchor date (today or later). An undated or overdue task is moved onto it:
    // left in the past it would be swept as a missed day the moment it was linked.
    await d.execute(
      `UPDATE todos SET repeat_id = $1, due_date = CASE WHEN due_date IS NULL OR due_date < $2 THEN $2 ELSE due_date END,
         repeat_day = CASE WHEN due_date IS NULL OR due_date < $2 THEN $2 ELSE due_date END, updated_at = $3 WHERE id = $4`,
      [id, rule.anchor, t, task.id]);
  }
  await ensureRepeats();
  emitTodosChanged();
}

let running: Promise<void> | null = null;

/**
 * Make today's copies and drop unfinished copies from earlier days. Idempotent and serialized, so it is safe to call
 * on launch, on every date change and after edits. A copy the user deleted today is not made again (deleted rows count).
 */
export function ensureRepeats(today: string = todayKey()): Promise<void> {
  const run = async () => {
    const d = await db();
    const rows = await d.select<RepeatRow[]>(
      "SELECT id, title, notes, priority, subject_id, freq, days, anchor FROM todo_repeats WHERE deleted_at IS NULL");
    let changed = false;
    for (const r of rows.map(toRepeat)) {
      if (!occursOn(r, today)) continue;
      // Today is covered by any copy made for today, wherever it has since moved (even deleted: deleted stays deleted),
      // or by a live copy the user moved onto today. Matches plannedOn, so planned and real days agree.
      const have = await d.select<{ n: number }[]>(
        "SELECT COUNT(*) AS n FROM todos WHERE repeat_id = $1 AND (repeat_day = $2 OR (deleted_at IS NULL AND due_date = $2))",
        [r.id, today]);
      if ((have[0]?.n ?? 0) > 0) continue;
      // The new copy keeps the tags of the latest one, so tagging a repeating task sticks.
      const last = await d.select<{ id: string }[]>(
        "SELECT id FROM todos WHERE repeat_id = $1 AND deleted_at IS NULL ORDER BY repeat_day DESC, created_at DESC LIMIT 1", [r.id]);
      const tagIds = last[0]
        ? (await d.select<{ tag_id: string }[]>("SELECT tag_id FROM todo_tags WHERE todo_id = $1", [last[0].id])).map((x) => x.tag_id)
        : [];
      await createTodo({ title: r.title, notes: r.notes, priority: r.priority, subjectId: r.subject_id, dueDate: today, repeatId: r.id, tagIds });
      changed = true;
    }
    // Missed days disappear: through deleteTodo, so subtasks, reminders and calendar time blocks go with them.
    // Only untouched copies: one the user moved forward isn't stale, and one in progress is unlinked and kept.
    const live = "repeat_id IN (SELECT id FROM todo_repeats WHERE deleted_at IS NULL)";
    const pastDay = "done = 0 AND deleted_at IS NULL AND due_date < $1 AND COALESCE(repeat_day, due_date) < $1";
    const started = await d.execute(`UPDATE todos SET repeat_id = NULL WHERE ${pastDay} AND stage <> 'todo' AND ${live}`, [today]);
    const stale = await d.select<{ id: string }[]>(`SELECT id FROM todos WHERE ${pastDay} AND stage = 'todo' AND ${live}`, [today]);
    for (const s of stale) await deleteTodo(s.id);
    if (stale.length || started.rowsAffected) changed = true;
    if (changed) emitTodosChanged();
  };
  running = (running ?? Promise.resolve()).then(run, run);
  return running;
}
