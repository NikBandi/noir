/**
 * Kanban 3: regroupable board. Group by Stage (To do / In progress / Done 7 days), Subject or Priority.
 * Dropping a card into a column sets that field; cards reorder within a column. Every column is its own
 * rounded panel (header with count and "+", then an inset card list that wraps into a grid when wide).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { DndContext, DragOverlay } from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import { ColorDot, cx } from "../../../components/ui";
import { RubberSegment } from "../../../components/reactbits";
import { getSetting, setSetting } from "../../../lib/settings";
import { STAGES, updateTodo, type Priority, type Stage, type Todo, type TodoInput } from "../repo";
import { PriorityBars, TaskCard } from "../TaskCard";
import { StageIcon } from "../StageActions";
import {
  byManualOrder, commitMove, createFromText, DropZone, InlineAdd, SortableTaskCard, useById, useKanbanDnd,
  type Columns, type MoveResult,
} from "../dnd";
import type { GroupBy, ViewProps } from "./types";
import s from "./Kanban.module.css";

const NONE = "none";
const GROUPS: { value: GroupBy; label: string }[] = [
  { value: "stage", label: "Stage" }, { value: "subject", label: "Subject" }, { value: "priority", label: "Priority" },
];
const PRIORITY_COLS: { value: Priority; label: string }[] = [
  { value: 1, label: "P1 · High" }, { value: 2, label: "P2 · Normal" }, { value: 3, label: "P3 · Low" },
];

interface Column { key: string; label: string; color?: string | null; priority?: Priority; stage?: Stage }

const STAGE_COL: Record<Stage, string | undefined> = { todo: undefined, doing: s.colDoing, done: s.colDone };

export function BoardView({ data, tasks, showTags, onOpen, subjectFilter, recentDone = [], tagFilter = [] }: ViewProps) {
  const [groupBy, setGroupBy] = useState<GroupBy>("stage");
  useEffect(() => { void getSetting<GroupBy>("todos.groupBy", "stage").then((g) => { if (GROUPS.some((x) => x.value === g)) setGroupBy(g); }); }, []);
  const changeGroup = (g: GroupBy) => { setGroupBy(g); void setSetting("todos.groupBy", g); };

  // Done column only exists when grouping by stage.
  const shown = useMemo(() => (groupBy === "stage" ? [...tasks, ...recentDone] : tasks), [groupBy, tasks, recentDone]);
  const byId = useById(shown);

  const cols: Column[] = useMemo(() => {
    if (groupBy === "stage") return STAGES.map((st) => ({ key: st.value, label: st.label, stage: st.value }));
    if (groupBy === "priority") return PRIORITY_COLS.map((p) => ({ key: String(p.value), label: p.label, priority: p.value }));
    const subs = subjectFilter ? data.subjects.filter((x) => x.id === subjectFilter) : data.subjects;
    const out: Column[] = subs.map((x) => ({ key: x.id, label: x.name, color: x.color }));
    if (!out.length || shown.some((t) => !t.subject_id || !data.subjectById[t.subject_id])) out.push({ key: NONE, label: "No subject", color: null });
    return out;
  }, [groupBy, data.subjects, data.subjectById, subjectFilter, shown]);

  const keyOf = useCallback((t: Todo): string => {
    if (groupBy === "stage") return t.stage;
    if (groupBy === "priority") return String(t.priority);
    return t.subject_id && data.subjectById[t.subject_id] ? t.subject_id : NONE;
  }, [groupBy, data.subjectById]);

  const base: Columns = useMemo(() => {
    const out: Columns = Object.fromEntries(cols.map((c) => [c.key, [] as string[]]));
    for (const t of [...shown].sort(byManualOrder)) out[keyOf(t)]?.push(t.id);
    return out;
  }, [cols, shown, keyOf]);

  const commit = useCallback(async (r: MoveResult) => {
    const t = byId[r.id];
    let patch: Promise<void> | null = null;
    if (t && r.from !== r.to) {
      if (groupBy === "stage") patch = updateTodo(r.id, { stage: r.to as Stage });
      else if (groupBy === "priority") patch = updateTodo(r.id, { priority: Number(r.to) as Priority });
      else patch = updateTodo(r.id, { subject_id: r.to === NONE ? null : r.to });
    }
    await commitMove(r, byId, patch);
  }, [byId, groupBy]);

  const { columns, activeId, contextProps, dropAnimation } = useKanbanDnd(base, commit, data.reload);
  const active = activeId ? byId[activeId] : null;

  const inputFor = (key: string): Omit<TodoInput, "title" | "tagIds"> => {
    if (groupBy === "stage") return { stage: key as Stage, subjectId: subjectFilter };
    if (groupBy === "priority") return { priority: Number(key) as Priority, subjectId: subjectFilter };
    return { subjectId: key === NONE ? null : key };
  };

  return (
    <DndContext {...contextProps}>
      <div className={cx(s.boardWrap, activeId && s.dragging)}>
        <div className={s.boardBar}>
          <span className={s.hint}>Drop a card in a column to set its {groupBy}</span>
          <RubberSegment size="sm" label="Group by" value={groupBy} onChange={changeGroup} options={GROUPS} />
        </div>
        <div className={s.boardScroll}>
          <div className={s.board} style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(272px, 1fr))` }}>
            {cols.map((c) => {
              const ids = columns[c.key] ?? [];
              return (
                <DropZone key={c.key} id={c.key} className={cx(s.panel, s.boardPanel, c.stage && STAGE_COL[c.stage])} label={c.label}>
                  <div className={s.panelHead}>
                    {c.stage ? <StageIcon stage={c.stage} className={s.stageIcon} />
                      : c.priority ? <PriorityBars priority={c.priority} />
                      : c.color !== undefined && (c.color ? <ColorDot color={c.color} /> : <span className={s.noDot} />)}
                    <span className={s.colName}>{c.label}</span>
                    {c.stage === "done" && <span className={s.stageSub}>7 days</span>}
                    <span className={s.count}>{ids.length}</span>
                    <InlineAdd label={`Add to ${c.label}`} onCreate={(title) => createFromText(title, inputFor(c.key), tagFilter)} />
                  </div>
                  <div className={s.panelBody}>
                    <SortableContext id={c.key} items={ids} strategy={rectSortingStrategy}>
                      {ids.map((tid) => byId[tid] && (
                        <SortableTaskCard key={tid} task={byId[tid]} data={data} showTags={showTags} onOpen={onOpen}
                          hideSubject={groupBy === "subject"} />
                      ))}
                    </SortableContext>
                    {ids.length === 0 && (c.stage !== "done" && recentDone.some((t) => groupBy === "stage" || keyOf(t) === c.key)
                      ? <div className={cx(s.allClear, "m-enter")}>All clear</div>
                      : <div className={s.emptyHint}>Drop a task here</div>)}
                  </div>
                </DropZone>
              );
            })}
          </div>
        </div>
      </div>
      <DragOverlay dropAnimation={dropAnimation}>
        {active ? <TaskCard task={active} data={data} showTags={showTags} onOpen={() => {}} hideSubject={groupBy === "subject"} dragging focusable={false} /> : null}
      </DragOverlay>
    </DndContext>
  );
}
