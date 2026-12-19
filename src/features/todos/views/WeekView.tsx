/**
 * Week view (Kanban 7): seven day columns, Mon–Sun, with ‹ This week › navigation.
 * Drag cards between days to set `due_date`, reorder within a day, or drop a card from the
 * "No date" tray onto a day to schedule it (and back to unschedule). "+" adds inline, continuously.
 * Done tasks due that week sit at the bottom of their day, struck through.
 */
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { addDays, addWeeks, format, startOfWeek } from "date-fns";
import { useReduceMotion } from "../../../lib/motion";
import { ChevronDown, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import {
  closestCorners, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDroppable, useSensor, useSensors,
  type DragEndEvent, type DragOverEvent, type DragStartEvent, type UniqueIdentifier,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy, rectSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button, Checkbox, IconButton, cx } from "../../../components/ui";
import { toDateKey, todayKey } from "../../../lib/dates";
import { createTodo, setSortOrders, setTodoDone, updateTodo, type Todo } from "../repo";
import { TaskCard, taskAriaLabel } from "../TaskCard";
import { handleStageKey } from "../StageActions";
import { CardMotion, markBoardMounted, setDragging, sortOrderWrites } from "../dnd";
import { toast } from "../../../app/contextMenu";
import type { ViewProps } from "./types";
import { sfx } from "../../../lib/sfx";
import s from "./WeekView.module.css";

const NODATE = "nodate";
const dayId = (key: string) => `day:${key}`;
const keyOf = (container: string) => (container === NODATE ? null : container.slice(4));
type Columns = Record<string, string[]>;

export function WeekView({ data, tasks, showTags, onOpen, subjectFilter, tagFilter }: ViewProps) {
  const reduce = useReduceMotion();
  useState(markBoardMounted);
  const today = todayKey();
  const [offset, setOffset] = useState(0);
  const [trayOpen, setTrayOpen] = useState(true);
  const [adding, setAdding] = useState<string | null>(null);

  // `today` in deps so the week rolls over when the date changes while the view is open.
  const weekStart = useMemo(() => addWeeks(startOfWeek(new Date(), { weekStartsOn: 1 }), offset), [offset, today]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const keys = days.map((d) => toDateKey(d));
  const first = keys[0], last = keys[6];

  const byId = useMemo(() => Object.fromEntries(tasks.map((t) => [t.id, t])), [tasks]);
  const derived = useMemo<Columns>(() => {
    const cols: Columns = { [NODATE]: [] };
    for (const k of keys) cols[dayId(k)] = [];
    const ordered = [...tasks].sort((a, b) => a.sort_order - b.sort_order || a.created_at - b.created_at);
    for (const t of ordered) {
      if (!t.due_date) cols[NODATE].push(t.id);
      else if (cols[dayId(t.due_date)]) cols[dayId(t.due_date)].push(t.id);
    }
    return cols;
  }, [tasks, first]); // eslint-disable-line react-hooks/exhaustive-deps

  const doneByDay = useMemo(() => {
    const out: Record<string, Todo[]> = {};
    for (const t of data.tasks) {
      if (!t.done || !t.due_date || t.due_date < first || t.due_date > last) continue;
      if (subjectFilter && t.subject_id !== subjectFilter) continue;
      if (tagFilter?.length && !tagFilter.some((x) => t.tag_ids.includes(x))) continue;
      (out[t.due_date] ??= []).push(t);
    }
    return out;
  }, [data.tasks, first, last, subjectFilter, tagFilter]);

  // ---- drag state: a local copy of the columns while dragging (and until the reload lands)
  const [override, setOverride] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const columns = override ?? derived;
  const startContainer = useRef<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const findContainer = (id: UniqueIdentifier, cols: Columns): string | null => {
    const sid = String(id);
    if (sid in cols) return sid;
    return Object.keys(cols).find((c) => cols[c].includes(sid)) ?? null;
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    setDragging(true);
    setActiveId(String(active.id));
    setOverride(derived);
    startContainer.current = findContainer(active.id, derived);
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    setOverride((prev) => {
      const cols = prev ?? derived;
      const from = findContainer(active.id, cols);
      const to = findContainer(over.id, cols);
      if (!from || !to || from === to) return prev;
      const id = String(active.id);
      const target = cols[to].filter((x) => x !== id);
      const overIdx = target.indexOf(String(over.id));
      const at = overIdx < 0 ? target.length : overIdx;
      return { ...cols, [from]: cols[from].filter((x) => x !== id), [to]: [...target.slice(0, at), id, ...target.slice(at)] };
    });
  };

  const finish = () => { window.setTimeout(() => setDragging(false)); setActiveId(null); startContainer.current = null; };

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    const id = String(active.id);
    let cols = override ?? derived;
    const container = findContainer(id, cols);
    const origin = startContainer.current;
    finish();
    if (!over || !container) { setOverride(null); return; }
    const overContainer = findContainer(over.id, cols);
    if (overContainer === container && over.id !== active.id && !(String(over.id) in cols)) {
      const list = cols[container];
      cols = { ...cols, [container]: arrayMove(list, list.indexOf(id), list.indexOf(String(over.id))) };
      setOverride(cols);
    }
    const ids = cols[container];
    const moved = container !== origin;
    const reordered = ids.join() !== (derived[container] ?? []).join();
    if (!moved && !reordered) { setOverride(null); return; }
    try {
      // Only the moved card gets a new sort_order (midpoint between its neighbours).
      await setSortOrders(sortOrderWrites(ids, byId, id));
      if (moved) await updateTodo(id, { due_date: keyOf(container) });
      await data.reload();
    } catch (e) {
      console.error("Move failed", e);
      toast("Couldn't move the task");
    } finally {
      setOverride(null);
    }
  };

  const onDragCancel = () => { finish(); setOverride(null); };

  const activeTask = activeId ? byId[activeId] : null;
  const weekCount = keys.reduce((n, k) => n + (derived[dayId(k)]?.length ?? 0) + (doneByDay[k]?.length ?? 0), 0);
  const weekLabel = offset === 0 ? "This week" : offset === 1 ? "Next week" : offset === -1 ? "Last week" : `${format(days[0], "d MMM")} – ${format(days[6], "d MMM")}`;

  return (
    <div className={s.wrap}>
      <header className={s.header}>
        <div>
          <h2 className={s.heading}>{weekLabel}</h2>
          <p className={s.sub}>{weekCount} task{weekCount === 1 ? "" : "s"} in the week of {format(days[0], "d MMM")}</p>
        </div>
        <div className={s.nav}>
          <IconButton label="Previous week" variant="outline" onClick={() => setOffset((o) => o - 1)}><ChevronLeft size={16} /></IconButton>
          <Button size="sm" variant={offset === 0 ? "ghost" : "outline"} disabled={offset === 0} onClick={() => setOffset(0)}>This week</Button>
          <IconButton label="Next week" variant="outline" onClick={() => setOffset((o) => o + 1)}><ChevronRight size={16} /></IconButton>
        </div>
      </header>

      <DndContext sensors={sensors} collisionDetection={closestCorners}
        onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={(e) => void onDragEnd(e)} onDragCancel={onDragCancel}>
        <div className={s.grid}>
          {days.map((d, i) => {
            const k = keys[i];
            const id = dayId(k);
            const isToday = k === today;
            const ids = columns[id] ?? [];
            const done = doneByDay[k] ?? [];
            return (
              <DropColumn key={k} id={id} className={cx(s.col, isToday && s.colToday, k < today && s.colPast)}>
                <div className={s.colHead}>
                  <span className={s.dayName}>{isToday ? "Today" : format(d, "EEE")} <b>{format(d, "d")}</b></span>
                  <span className={s.colCount}>{ids.length + done.length || ""}</span>
                  <IconButton label={`Add a task on ${format(d, "EEEE d MMM")}`} className={s.plus} onClick={() => setAdding(k)}><Plus size={14} /></IconButton>
                </div>
                <SortableContext id={id} items={ids} strategy={verticalListSortingStrategy}>
                  <div className={s.cards}>
                    {ids.map((tid) => byId[tid] && (
                      <SortableCard key={tid} task={byId[tid]} data={data} reduce={!!reduce}>
                        <TaskCard task={byId[tid]} data={data} showTags={showTags} onOpen={onOpen} compact focusable={false} />
                      </SortableCard>
                    ))}
                    {adding === k && (
                      <InlineAdd onClose={() => setAdding(null)} onAdd={(title) => { sfx("pop"); return createTodo({ title, dueDate: k, subjectId: subjectFilter, tagIds: tagFilter?.length ? tagFilter : undefined }); }} />
                    )}
                    {done.map((t) => <DoneCard key={t.id} task={t} onOpen={onOpen} />)}
                  </div>
                </SortableContext>
              </DropColumn>
            );
          })}
        </div>

        <DropColumn id={NODATE} className={cx(s.tray, !trayOpen && s.trayClosed)}>
          <button type="button" className={s.trayHead} aria-expanded={trayOpen} onClick={() => setTrayOpen((o) => !o)}>
            <ChevronDown size={14} className={cx(s.trayChev, !trayOpen && s.trayChevClosed)} />
            No date <span className={s.colCount}>{columns[NODATE].length}</span>
            {!trayOpen && <span className={s.trayHint}>Drop here to unschedule</span>}
          </button>
          {trayOpen && (
            <SortableContext id={NODATE} items={columns[NODATE]} strategy={rectSortingStrategy}>
              <div className={s.trayCards}>
                {columns[NODATE].map((tid) => byId[tid] && (
                  <SortableCard key={tid} task={byId[tid]} data={data} reduce={!!reduce}>
                    <TaskCard task={byId[tid]} data={data} showTags={showTags} onOpen={onOpen} compact focusable={false} />
                  </SortableCard>
                ))}
                {!columns[NODATE].length && <span className={s.trayEmpty}>Everything is scheduled. Drag a card here to clear its date.</span>}
              </div>
            </SortableContext>
          )}
        </DropColumn>

        <DragOverlay dropAnimation={reduce ? null : undefined}>
          {activeTask && (
            <div className={s.overlay}>
              <TaskCard task={activeTask} data={data} showTags={showTags} onOpen={onOpen} compact dragging />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

function DropColumn({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return <section ref={setNodeRef} className={cx(className, isOver && s.over)}>{children}</section>;
}

/** Drag wrapper (owns focus; Space/Enter pick it up). 1 / 2 / 3 and [ / ] set its stage. */
function SortableCard({ task, data, reduce, children }: {
  task: Todo; data: ViewProps["data"]; reduce: boolean; children: ReactNode;
}) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: task.id });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    listeners?.onKeyDown?.(e);
    if (isDragging || e.defaultPrevented || e.target !== e.currentTarget) return;
    handleStageKey(e, task);
  };
  return (
    <div ref={setNodeRef} className={cx(s.cardSlot, isDragging && s.cardGhost)}
      style={{ transform: CSS.Translate.toString(transform), transition: reduce ? undefined : transition }}
      {...attributes} {...listeners} onKeyDown={onKeyDown}
      data-task-focus={task.id} aria-label={taskAriaLabel(task, data)} aria-keyshortcuts="1 2 3 [ ]">
      <CardMotion id={task.id}>{children}</CardMotion>
    </div>
  );
}

function DoneCard({ task, onOpen }: { task: Todo; onOpen: (id: string) => void }) {
  return (
    <div className={s.done} role="button" tabIndex={0} data-task-focus={task.id} onClick={() => onOpen(task.id)}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpen(task.id); }}>
      <Checkbox checked onChange={() => void setTodoDone(task.id, false)} label={`Restore ${task.title} to To do`} />
      <span className={s.doneTitle}>{task.title}</span>
    </div>
  );
}

function InlineAdd({ onAdd, onClose }: { onAdd: (title: string) => Promise<unknown>; onClose: () => void }) {
  const [draft, setDraft] = useState("");
  return (
    <input className={s.addInput} autoFocus value={draft} placeholder="New task" aria-label="New task"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (!draft.trim()) onClose(); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          const title = draft.trim();
          if (title) { setDraft(""); onAdd(title).catch((err) => { console.error("Create failed", err); toast("Couldn't add the task"); }); }
        } else if (e.key === "Escape") { e.preventDefault(); onClose(); }
      }} />
  );
}
