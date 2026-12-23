/**
 * Today's tasks: overdue + due today, grouped by subject, priority-sorted, with stage quick actions,
 * a progress ring, continuous inline add (due today) and a "Done today" tail struck through.
 */
import { CardBody, CardToggle, cardClick, useCardOpen } from "./collapse";
import { forwardRef, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { format, parseISO } from "date-fns";
import { Plus, Repeat, Target, Timer } from "lucide-react";
import { Checkbox, Chip, ColorDot, cx } from "../../components/ui";
import { useNav } from "../../app/nav";
import { todayKey } from "../../lib/dates";
import { contextActions } from "../../app/contextMenu";
import { useFocus } from "../focus/FocusContext";
import { createTodo, setTodoDone, type Priority, type Todo } from "../todos/repo";
import type { TaskData } from "../todos/useTaskData";
import { StageActions } from "../todos/StageActions";
import { PriorityBars, taskContextItems } from "../todos/TaskCard";
import { isPlanned } from "../todos/planned";
import { useDayFade } from "./dayFade";
import { usePendingDone } from "../todos/completing";
import { useSettle } from "../todos/useSettle";
import s from "./Today.module.css";

const noop = () => {};

interface Group { id: string; name: string; color: string | null; tasks: Todo[] }

interface Props {
  data: TaskData; open: Todo[]; doneToday: Todo[]; today: string;
  /** A picked day other than today, with its tasks (see TodayPage); null shows today. */
  day: string | null; dayTasks: Todo[];
  style?: CSSProperties;
}

export const TasksCard = forwardRef<HTMLInputElement, Props>(
  function TasksCard({ data, open, doneToday, today, day, dayTasks, style }, addRef) {
    const { go } = useNav();
    const open_tasks = useCardOpen("tasks");
    // Just-ticked rows stay in their group for a beat (box fills, strike draws), then move to "Done today".
    const { settling, hold } = useSettle();
    const held = useMemo(() => data.tasks.filter((t) => t.done && settling.has(t.id)), [data.tasks, settling]);
    const shownOpen = useMemo(() => {
      const ids = new Set(open.map((t) => t.id));
      return [...open, ...held.filter((t) => !ids.has(t.id))];
    }, [open, held]);
    const shownDone = useMemo(() => doneToday.filter((t) => !settling.has(t.id)), [doneToday, settling]);
    const total = open.length + doneToday.length;
    const plannedMin = useMemo(
      () => open.reduce((sum, t) => sum + (t.estimate_min && t.estimate_min > 0 ? t.estimate_min : 0), 0),
      [open],
    );
    const plannedLabel = plannedMin > 0
      ? plannedMin >= 60
        ? `${Math.floor(plannedMin / 60)}h${plannedMin % 60 ? ` ${plannedMin % 60}m` : ""}`
        : `${plannedMin}m`
      : null;
    const fadeRef = useDayFade<HTMLDivElement>("tasks", day ?? today);

    const groups = useMemo<Group[]>(() => {
      const by = new Map<string, Group>();
      for (const t of shownOpen) {
        const sub = t.subject_id ? data.subjectById[t.subject_id] : undefined;
        const id = sub?.id ?? "";
        if (!by.has(id)) by.set(id, { id, name: sub?.name ?? "No subject", color: sub?.color ?? null, tasks: [] });
        by.get(id)!.tasks.push(t);
      }
      const order = (g: Group) => (g.id ? data.subjectById[g.id]?.sort_order ?? 0 : Number.MAX_SAFE_INTEGER);
      return [...by.values()].sort((a, b) => order(a) - order(b));
    }, [shownOpen, data.subjectById]);

    const past = !!day && day < today;
    const dayLabel = day ? format(parseISO(day), "EEE d MMM") : "";
    const headFadeRef = useDayFade<HTMLDivElement>("tasksHead", day ?? today);

    // One card for today and a picked day: the section keeps its identity (no remount), its header and list
    // crossfade (useDayFade) and CardBody glides the height change, so neighbours never jump.
    return (
      <section data-collapsed={!open_tasks[0] || undefined} onClick={(e) => cardClick(e, open_tasks)} className={cx(s.card, s.tasksCard)} style={style}
        aria-label={day ? `Tasks for ${dayLabel}` : "Today's tasks"}>
        <div className={s.cardHead} data-card-head ref={headFadeRef}>
          <CardToggle isOpen={open_tasks[0]} onToggle={open_tasks[1]}>{!day ? "Today's tasks" : past ? `Done on ${dayLabel}` : `Tasks for ${dayLabel}`}</CardToggle>
          {!day && (
            <div className={s.headTools}>
              {plannedLabel && <span className={cx(s.groupCount, "mono")} title="Estimated time for open tasks today">{plannedLabel} est</span>}
              {total > 0 && <ProgressRing done={doneToday.length} total={total} />}
              <button type="button" className={s.linkBtn} onClick={() => go("todos")}>All tasks</button>
            </div>
          )}
        </div>
        <CardBody id="tasks" open={open_tasks[0]}>
          {!past && <AddTask ref={addRef} day={day ?? undefined} />}

          <div className={s.taskScroll} ref={fadeRef}>
            {day ? (
              dayTasks.length === 0
                ? <div className={s.empty}><div className={s.emptyTitle}>{past ? "Nothing finished that day" : "Nothing due"}</div></div>
                : <ul className={s.taskList}>{dayTasks.map((t) => <TaskRow key={t.id} task={t} data={data} today={today} />)}</ul>
            ) : total === 0 ? (
              <div className={s.empty}>
                <div className={s.emptyArt} aria-hidden><span /><span /><span /></div>
                <div className={s.emptyTitle}>No tasks due today</div>
                <div className={s.emptyText}>Add one above or press <kbd className={s.kbd}>N</kbd>.</div>
              </div>
            ) : (
              <>
                {shownOpen.length === 0 && (
                  <div className={s.allDone}>All done for today.</div>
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
                      {g.tasks.map((t) => <TaskRow key={t.id} task={t} data={data} today={today} onComplete={hold} />)}
                    </ul>
                  </div>
                ))}
                {shownDone.length > 0 && (
                  <div className={s.group}>
                    <div className={s.groupHead}><span>Done today</span><span className={cx(s.groupCount, "mono")}>{shownDone.length}</span></div>
                    <ul className={s.taskList}>
                      {shownDone.map((t) => <TaskRow key={t.id} task={t} data={data} today={today} />)}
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

function TaskRow({ task, data, today, onComplete = noop }: { task: Todo; data: TaskData; today: string; onComplete?: (id: string) => void }) {
  const planned = isPlanned(task);
  const { go } = useNav();
  const { lockIn, todoId, status } = useFocus();
  const overdue = !task.done && !!task.due_date && task.due_date < today;
  const focusing = status !== "idle" && todoId === task.id;
  const tags = task.tag_ids.map((id) => data.tagById[id]).filter(Boolean).slice(0, 3);
  const subs = data.subtasks[task.id];
  const open = () => go("todos");
  const completing = usePendingDone(task.id);

  return (
    <li className={cx(s.taskRow, task.done && s.taskDone, task.stage === "doing" && s.taskDoing, planned && s.taskPlanned)}
      title={planned ? "Repeats · can be ticked on the day" : undefined}
      {...(planned ? {} : contextActions(() => taskContextItems(task, { onOpen: open, lockIn })))}>
      <Checkbox checked={task.done} label={task.done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`} disabled={planned}
        onChange={(v) => { if (v) onComplete(task.id); void setTodoDone(task.id, v).catch(console.error); }} />
      <PriorityBars priority={task.priority} />
      <span className={s.taskTitle} title={task.title}><span className="m-strike" data-done={task.done || completing}>{task.title}</span></span>
      {task.repeat_id && <Repeat size={11} className={s.taskMeta} aria-label="Repeats" />}
      {(task.estimate_min ?? 0) > 0 && (
        <span className={cx(s.taskMeta, "mono")} title={`Estimated ${task.estimate_min} min`}>
          {task.estimate_min! >= 60
            ? `${Math.floor(task.estimate_min! / 60)}h${task.estimate_min! % 60 ? ` ${task.estimate_min! % 60}m` : ""}`
            : `${task.estimate_min}m`}
        </span>
      )}
      {subs && subs.length > 0 && (
        <span className={cx(s.taskMeta, "mono")} title="Subtasks done">{subs.filter((x) => x.done).length}/{subs.length}</span>
      )}
      {tags.map((t) => <Chip key={t.id} color={t.color} className={s.taskTag}>#{t.name}</Chip>)}
      {overdue && <span className={s.overdue} title="Overdue">{format(parseISO(task.due_date!), "MMM d")}</span>}
      {focusing && <span className={s.focusing}><Timer size={12} aria-hidden /> Focusing</span>}
      {!task.done && !planned && (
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

/** The unsent add text. Module-level so it survives the add row unmounting (a past day has none). */
let draft = "";

/** Enter adds (due today, or `day`) and keeps focus for the next one. Trailing "!1" / "!2" / "!3" sets priority. */
const AddTask = forwardRef<HTMLInputElement, { day?: string }>(function AddTask({ day }, ref) {
  const [title, setTitleState] = useState(() => draft);
  const setTitle = (v: string) => { draft = v; setTitleState(v); };
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const m = title.trim().match(/^(.*?)(?:\s+!([123]))?$/);
    const clean = (m?.[1] ?? "").trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await createTodo({ title: clean, dueDate: day ?? todayKey(), priority: (m?.[2] ? Number(m[2]) : 2) as Priority });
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
        placeholder={day ? `Add to ${format(parseISO(day), "EEE d")}…` : "Add a task for today…"}
        aria-label={day ? `Add a task due ${format(parseISO(day), "EEEE d MMMM")}` : "Add a task due today"} aria-keyshortcuts={day ? undefined : "N"} />
      {!title.trim() && !day && <kbd className={s.kbd}>N</kbd>}
    </label>
  );
});
