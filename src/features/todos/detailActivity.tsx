/** Activity list: the todo_activity log plus completed focus sessions, newest first. */
import { useEffect, useState } from "react";
import { ArrowRight, Flag, Plus, Tag as TagIcon, Timer, StickyNote } from "lucide-react";
import { cx } from "../../components/ui";
import { listActivity, STAGES, type Activity, type Todo } from "./repo";
import type { TaskData } from "./useTaskData";
import { focusSessionsFor, relTime, type FocusSessionRow } from "./detailBits";
import s from "./DetailPanel.module.css";

interface Item { id: string; at: number; text: string; kind: string }

function describe(a: Activity, data: TaskData): string {
  switch (a.kind) {
    case "created": return "Created";
    case "stage": return a.detail === "done" ? "Completed" : `Moved to ${STAGES.find((x) => x.value === a.detail)?.label ?? a.detail}`;
    case "subject": return a.detail ? `Subject set to ${data.subjectById[a.detail]?.name ?? "a removed subject"}` : "Subject cleared";
    case "priority": return `Priority set to P${a.detail}`;
    case "focus": return "Focus session";
    case "note": return a.detail || "Note";
    default: return a.detail ? `${a.kind}: ${a.detail}` : a.kind;
  }
}

const ICON: Record<string, typeof Plus> = { created: Plus, stage: ArrowRight, subject: TagIcon, priority: Flag, focus: Timer, note: StickyNote };

export function DetailActivity({ task, data }: { task: Todo; data: TaskData }) {
  const [log, setLog] = useState<Activity[]>([]);
  const [sessions, setSessions] = useState<FocusSessionRow[]>([]);
  const focusCount = data.focusCounts[task.id] ?? 0;

  // Re-read whenever the task changes (every mutation bumps updated_at) or its focus count moves.
  useEffect(() => {
    let live = true;
    Promise.all([listActivity(task.id).catch(() => []), focusSessionsFor(task.id).catch(() => [])]).then(([a, f]) => {
      if (live) { setLog(a); setSessions(f); }
    });
    return () => { live = false; };
  }, [task.id, task.updated_at, focusCount]);

  const items: Item[] = [
    ...log.filter((a) => a.kind !== "focus").map((a) => ({ id: a.id, at: a.created_at, text: describe(a, data), kind: a.kind })),
    ...sessions.map((f) => {
      const mins = f.ended_at ? Math.max(1, Math.round((f.ended_at - f.started_at) / 60000)) : f.planned_min;
      return { id: f.id, at: f.ended_at ?? f.started_at, text: `Focus session ${mins}m`, kind: "focus" };
    }),
  ].sort((a, b) => b.at - a.at);

  // Subtasks don't log activity; show their creation time instead of an empty list.
  if (!items.length) items.push({ id: "created", at: task.created_at, text: "Created", kind: "created" });

  return (
    <section className={s.section}>
      <h3 className={s.sectionTitle}>Activity</h3>
      <ol className={s.activity}>
        {items.map((it) => {
          const Icon = ICON[it.kind] ?? ArrowRight;
          return (
            <li key={it.id} className={s.actItem}>
              <span className={cx(s.actIcon, it.kind === "focus" && s.actIconFill)} aria-hidden><Icon size={11} strokeWidth={2.4} /></span>
              <span className={s.actText}>{it.text}</span>
              <span className={s.actTime} title={new Date(it.at).toLocaleString()}>· {relTime(it.at)}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
