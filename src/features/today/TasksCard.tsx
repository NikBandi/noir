/**
 * Today's tasks: overdue + due today, grouped by subject, priority-sorted, with stage quick actions,
 * a progress ring, continuous inline add (due today) and a "Done today" tail struck through.
 */
import { CardBody, CardToggle, cardClick, useCardOpen } from "./collapse";
import { forwardRef, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { format, parseISO } from "date-fns";
import { CornerDownLeft, ListTodo, Plus, Target, Timer } from "lucide-react";
import { Checkbox, Chip, ColorDot, cx } from "../../components/ui";
import { useNav } from "../../app/nav";
import { todayKey } from "../../lib/dates";
import { contextActions } from "../../app/contextMenu";
import { useFocus } from "../focus/FocusContext";
import { createTodo, setTodoDone, type Priority, type Todo } from "../todos/repo";
import type { TaskData } from "../todos/useTaskData";
import { StageActions } from "../todos/StageActions";
import { PriorityBars, taskContextItems } from "../todos/TaskCard";
import s from "./Today.module.css";

interface Group { id: string; name: string; color: string | null; tasks: Todo[] }

export const TasksCard = forwardRef<HTMLInputElement, { data: TaskData; open: Todo[]; doneToday: Todo[]; today: string; style?: CSSProperties }>(
  function TasksCard({ data, open, doneToday, today, style }, addRef) {
    const { go } = useNav();
    const open_tasks = useCardOpen("tasks");
    const total = open.length + doneToday.length;

    const groups = useMemo<Group[]>(() => {
      const by = new Map<string, Group>();
      for (const t of open) {
        const sub = t.subject_id ? data.subjectById[t.subject_id] : undefined;
        const id = sub?.id ?? "";
        if (!by.has(id)) by.set(id, { id, name: sub?.name ?? "No subject", color: sub?.color ?? null, tasks: [] });
        by.get(id)!.tasks.push(t);
      }
      const order = (g: Group) => (g.id ? data.subjectById[g.id]?.sort_order ?? 0 : Number.MAX_SAFE_INTEGER);
      return [...by.values()].sort((a, b) => order(a) - order(b));
    }, [open, data.subjectById]);

    return (
      <section data-collapsed={!open_tasks[0] || undefined} onClick={(e) => cardClick(e, open_tasks)} className={cx(s.card, s.tasksCard, s.enter)} style={style} aria-label="Today's tasks">
        <div className={s.cardHead} data-card-head>
          <CardToggle isOpen={open_tasks[0]} onToggle={open_tasks[1]}><ListTodo size={13} aria-hidden /> Today's tasks</CardToggle>
          <div className={s.headTools}>
            {total > 0 && <ProgressRing done={doneToday.length} total={total} />}
            <button type="button" className={s.linkBtn} onClick={() => go("todos")}>All tasks</button>
          </div>
        </div>
        <CardBody id="tasks" open={open_tasks[0]}>
          <AddTask ref={addRef} />

          <div className={s.taskScroll}>
            {total === 0 ? (
              <div className={s.empty}>
                <div className={s.emptyArt} aria-hidden><span /><span /><span /></div>
                <div className={s.emptyTitle}>A clean slate</div>
                <div className={s.emptyText}>Nothing due today. Add a task above or press <kbd className={s.kbd}>N</kbd>.</div>
              </div>
            ) : (
              <>
                {open.length === 0 && (
                  <div className={s.allDone}>Everything for today is done. Nice work.</div>
                )}
                {groups.map((g) => (
                  <div key={g.id || "none"} className={s.group}>
                    {(groups.length > 1 || g.id) && (
                      <div className={s.groupHead}>
                        {g.color ? <ColorDot color={g.color} /> : <span className={s.dotBlank} />}
                        <span>{g.name}</span>
                        <span className={cx(s.groupCount, "mono")}>{g.tasks.length}</span>
                      </div>
                    )}
                    <ul className={s.taskList}>
                      {g.tasks.map((t) => <TaskRow key={t.id} task={t} data={data} today={today} />)}
                    </ul>
                  </div>
                ))}
                {doneToday.length > 0 && (
                  <div className={s.group}>
                    <div className={s.groupHead}><span>Done today</span><span className={cx(s.groupCount, "mono")}>{doneToday.length}</span></div>
                    <ul className={s.taskList}>
                      {doneToday.map((t) => <TaskRow key={t.id} task={t} data={data} today={today} />)}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        </CardBody>
      </section>
    );
  },
);

function TaskRow({ task, data, today }: { task: Todo; data: TaskData; today: string }) {
  const { go } = useNav();
  const { lockIn, todoId, status } = useFocus();
  const overdue = !task.done && !!task.due_date && task.due_date < today;
  const focusing = status !== "idle" && todoId === task.id;
  const tags = task.tag_ids.map((id) => data.tagById[id]).filter(Boolean).slice(0, 3);
  const subs = data.subtasks[task.id];
  const open = () => go("todos");

  return (
    <li className={cx(s.taskRow, task.done && s.taskDone, task.stage === "doing" && s.taskDoing)}
      {...contextActions(() => taskContextItems(task, { onOpen: open, lockIn }))}>
      <Checkbox checked={task.done} label={task.done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`}
        onChange={(v) => void setTodoDone(task.id, v).catch(console.error)} />
      <PriorityBars priority={task.priority} />
      <span className={s.taskTitle} title={task.title}>{task.title}</span>
      {subs && subs.length > 0 && (
        <span className={cx(s.taskMeta, "mono")} title="Subtasks done">{subs.filter((x) => x.done).length}/{subs.length}</span>
      )}
      {tags.map((t) => <Chip key={t.id} color={t.color} className={s.taskTag}>#{t.name}</Chip>)}
      {overdue && <span className={s.overdue} title="Overdue">{format(parseISO(task.due_date!), "MMM d")}</span>}
      {focusing && <span className={s.focusing}><Timer size={12} aria-hidden /> Focusing</span>}
      {!task.done && (
        <span className={s.rowTools}>
          <StageActions task={task} size="sm" />
          {!focusing && (
            <button type="button" className={s.rowLock} onClick={() => lockIn(task.id)} aria-label={`Lock in on "${task.title}"`} title="Lock in on this">
              <Target size={13} />
            </button>
          )}
        </span>
      )}
    </li>
  );
}

function ProgressRing({ done, total }: { done: number; total: number }) {
  const r = 9, c = 2 * Math.PI * r;
  const pct = total ? done / total : 0;
  return (
    <span className={s.ring} role="img" aria-label={`${done} of ${total} done`}>
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r={r} className={s.ringTrack} />
        <circle cx="12" cy="12" r={r} className={s.ringFill} strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
      <span className="mono">{done}/{total} done</span>
    </span>
  );
}

/** Enter adds (due today) and keeps focus for the next one. Trailing "!1" / "!2" / "!3" sets priority. */
const AddTask = forwardRef<HTMLInputElement>(function AddTask(_, ref) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const m = title.trim().match(/^(.*?)(?:\s+!([123]))?$/);
    const clean = (m?.[1] ?? "").trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await createTodo({ title: clean, dueDate: todayKey(), priority: (m?.[2] ? Number(m[2]) : 2) as Priority });
      setTitle("");
    } catch (e) { console.error(e); } finally { setBusy(false); }
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); void submit(); }
    if (e.key === "Escape") { setTitle(""); e.currentTarget.blur(); }
  };

  return (
    <label className={s.add}>
      <Plus size={15} aria-hidden className={s.addIcon} />
      <input ref={ref} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={onKey}
        placeholder="Add a task for today…" aria-label="Add a task due today" aria-keyshortcuts="N" />
      {title.trim() ? <span className={s.addHint}><CornerDownLeft size={12} aria-hidden /> add · !1 high</span> : <kbd className={s.kbd}>N</kbd>}
    </label>
  );
});
