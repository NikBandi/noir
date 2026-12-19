/**
 * Minimal view: one clean centered column of Swipe Rows. A full swipe completes; the drawer offers
 * Complete / Priority (cycles) / Delete (5 s undo). Tasks completed today sink under a divider.
 * The list always ends with an empty row: type + Enter adds and keeps you there for the next one.
 * Hovering (or focusing) a row reveals a To do / In progress / Done cluster; 1 / 2 / 3 or [ / ] on a focused row.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { spring, useReduceMotion } from "../../../lib/motion";
import { Check, Flag, Trash2 } from "lucide-react";
import { Checkbox, cx } from "../../../components/ui";
import { SwipeRow } from "../../../components/reactbits";
import { startOfDayMs, todayKey } from "../../../lib/dates";
import { createTodo, deleteTodo, restoreTodos, setTodoDone, updateTodo, type Priority, type Todo } from "../repo";
import { DueChip, TaskMeta } from "../detailBits";
import { PriorityBars, taskAriaLabel, taskContextItems } from "../TaskCard";
import { contextActions, toast } from "../../../app/contextMenu";
import { useFocus } from "../../focus/FocusContext";
import { handleStageKey, StageActions } from "../StageActions";
import type { ViewProps } from "./types";
import { useSettle } from "../useSettle";
import { sfx } from "../../../lib/sfx";
import s from "./MinimalView.module.css";

const nextPriority = (p: Priority): Priority => (p === 3 ? 1 : ((p + 1) as Priority));

export function MinimalView({ data, tasks, showTags, onOpen, subjectFilter, recentDone, tagFilter }: ViewProps) {
  const reduce = useReduceMotion();
  const today = todayKey();
  const { lockIn } = useFocus();
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const { settling, hold } = useSettle();
  // Just-completed rows stay put for a beat (tick + strike draw), then settle into "Done today".
  const held = data.tasks.filter((t) => t.done && settling.has(t.id) && !tasks.some((x) => x.id === t.id));
  const active = [...tasks, ...held].sort((a, b) => a.priority - b.priority || a.sort_order - b.sort_order);
  const dayStart = startOfDayMs();
  const doneToday = (recentDone ?? data.tasks.filter((t) => t.done && (!subjectFilter || t.subject_id === subjectFilter)))
    .filter((t) => (t.done_at ?? 0) >= dayStart && !settling.has(t.id))
    .sort((a, b) => (b.done_at ?? 0) - (a.done_at ?? 0));

  const complete = (t: Todo) => { if (t.done) return; hold(t.id); sfx("tick"); void setTodoDone(t.id, true); };
  const toggle = (t: Todo, v: boolean) => (v ? complete(t) : void setTodoDone(t.id, false));
  const remove = async (t: Todo) => {
    try {
      const ids = await deleteTodo(t.id);
      sfx("whoosh");
      toast(`Deleted “${t.title}”`, { undo: () => void restoreTodos(ids) });
    } catch (e) { console.error("Delete failed", e); toast("Couldn't delete the task"); }
  };

  const add = async () => {
    const title = draft.trim();
    if (!title) return;
    setDraft("");
    await createTodo({ title, subjectId: subjectFilter, tagIds: tagFilter?.length ? tagFilter : undefined });
    sfx("pop");
    inputRef.current?.focus();
  };

  // Rows present when the view opens appear with the page (no per-row entrance or layout glide while the
  // screen transition runs); only rows added/reordered afterwards animate.
  const [settled, setSettled] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setSettled(true), 450); return () => window.clearTimeout(t); }, []);
  const rowMotion = reduce
    ? { initial: false as const, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : settled
      ? { layout: "position" as const, initial: { opacity: 0, y: -6 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, height: 0 } }
      : { initial: false as const, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, height: 0 } };

  return (
    <div className={s.wrap}>
      {active.length === 0 && doneToday.length > 0 && <p className={cx(s.allClear, "m-enter")}>All clear</p>}
      <ul className={s.list} aria-label="Tasks">
        <AnimatePresence initial={false}>
          {active.map((t) => (
            <motion.li key={t.id} className={s.item} {...rowMotion} transition={spring.snappy}>
              <SwipeRow
                label={t.title}
                height={48}
                commitLabel="Release to complete"
                onCommit={() => complete(t)}
                actions={[
                  { id: "complete", label: "Complete", icon: <Check size={16} />, onSelect: () => complete(t) },
                  { id: "priority", label: `P${nextPriority(t.priority)}`, icon: <Flag size={16} />, onSelect: () => void updateTodo(t.id, { priority: nextPriority(t.priority) }) },
                  { id: "delete", label: "Delete", icon: <Trash2 size={16} />, onSelect: () => void remove(t) },
                ]}
              >
                <Row task={t} data={data} showTags={showTags} today={today} onOpen={onOpen} onToggle={toggle}
                    menu={() => taskContextItems(t, { onOpen, lockIn, onDelete: (x) => void remove(x) })} />
              </SwipeRow>
            </motion.li>
          ))}
        </AnimatePresence>

        <li className={cx(s.item, s.addRow)}>
          <span className={s.placeholderBox} aria-hidden />
          <input ref={inputRef} className={s.addInput} value={draft} placeholder="Add a task"
            aria-label="Add a task" data-add-task
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") { e.preventDefault(); void add(); }
              else if (e.key === "Escape") { e.preventDefault(); e.currentTarget.blur(); }
            }} />
        </li>
      </ul>

      {doneToday.length > 0 && (
        <>
          <div className={s.divider} role="separator"><span>Done today · {doneToday.length}</span></div>
          <ul className={s.list} aria-label="Completed today">
            <AnimatePresence initial={false}>
              {doneToday.map((t) => (
                <motion.li key={t.id} className={cx(s.item, s.doneItem)} {...rowMotion} transition={spring.snappy}>
                  <Row task={t} data={data} showTags={showTags} today={today} onOpen={onOpen} onToggle={toggle}
                    menu={() => taskContextItems(t, { onOpen, lockIn, onDelete: (x) => void remove(x) })} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </>
      )}
    </div>
  );
}

function Row({ task, data, showTags, today, onOpen, onToggle, menu }: {
  task: Todo; data: ViewProps["data"]; showTags: boolean; today: string; onOpen: (id: string) => void;
  onToggle: (t: Todo, done: boolean) => void;
  menu: () => ReturnType<typeof taskContextItems>;
}) {
  return (
    <div className={cx(s.row, "m-row", task.done && s.rowDone)} role="button" tabIndex={0}
      data-task-focus={task.id} aria-label={taskAriaLabel(task, data, today)} aria-keyshortcuts="1 2 3 [ ]"
      onClick={() => onOpen(task.id)}
      {...contextActions(menu)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") onOpen(task.id);
        else handleStageKey(e, task);
      }}>
      <Checkbox checked={task.done} onChange={(v) => onToggle(task, v)} label={task.done ? `Mark ${task.title} not done` : `Complete ${task.title}`} />
      <span className={s.title}><span className="m-strike" data-done={task.done}>{task.title}</span></span>
      <StageActions task={task} size="sm" className={s.quick} />
      <span className={s.trail}>
        <TaskMeta task={task} data={data} showTags={showTags} />
        {!task.done && <DueChip task={task} today={today} />}
        <PriorityBars priority={task.priority} />
      </span>
    </div>
  );
}
