/**
 * Planned repeats: future days a repeating task will land on, shown before their copy exists (calendar, Today's picked
 * day). They are Todo-shaped so views can list them beside real tasks, but are read-only: isPlanned() tells them apart.
 */
import { useEffect, useState } from "react";
import { onTodosChanged, type Todo } from "./repo";
import { listRepeats, type Repeat } from "./repeats";
import { plannedOn } from "./repeatRule";

export const isPlanned = (t: Todo) => t.id.startsWith("plan:");

/** Live list of repeat templates; reloads whenever todos change (repeat on/off, edits). */
export function useRepeats(): Repeat[] {
  const [repeats, setRepeats] = useState<Repeat[]>([]);
  useEffect(() => {
    let alive = true, seq = 0;
    const load = () => { const mine = ++seq; listRepeats().then((r) => { if (alive && mine === seq) setRepeats(r); }, console.error); };
    load();
    const off = onTodosChanged(load);
    return () => { alive = false; off(); };
  }, []);
  return repeats;
}

/** Planned copies for `days` (date keys) after `today`, skipping days that already have a real copy in `todos`. */
export function plannedTodos(repeats: Repeat[], todos: Todo[], days: string[], today: string): Todo[] {
  return plannedOn(repeats, todos, days, today).map(({ repeat: r, date }) => ({
    id: `plan:${r.id}:${date}`, title: r.title, notes: r.notes, stage: "todo", priority: r.priority, subject_id: r.subject_id,
    tag_ids: [], done: false, done_at: null, due_date: date, parent_id: null, repeat_id: r.id, repeat_day: date, sort_order: 0,
    created_at: 0, updated_at: 0,
  }));
}
