/**
 * Kanban 2: swimlane board. Lanes = subjects (+ "No subject"), columns = To do / In progress / Done (last 7 days).
 * Drag a card to any cell to set its stage and subject; reorder within a cell. Space picks a focused card up;
 * 1 / 2 / 3 (or [ / ]) move a focused card between stages. Columns are divided by 1px rules that run
 * through the header, every lane head and every cell; cells lay cards out in a responsive grid.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { DndContext, DragOverlay } from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { Button, ColorDot, cx } from "../../../components/ui";
import { getSetting, setSetting } from "../../../lib/settings";
import { STAGES, updateTodo, type Stage, type Todo } from "../repo";
import { TaskCard } from "../TaskCard";
import { StageIcon } from "../StageActions";
import {
  byManualOrder, commitMove, createFromText, DropZone, InlineAdd, SortableTaskCard, useById, useKanbanDnd,
  type Columns, type MoveResult,
} from "../dnd";
import type { ViewProps } from "./types";
import s from "./Kanban.module.css";

const NONE = "none";
const cellId = (lane: string, stage: Stage) => `${lane}|${stage}`;
const parseCell = (id: string) => { const [lane, stage] = id.split("|"); return { lane, stage: stage as Stage }; };

interface Lane { key: string; name: string; color: string | null }

/** Per-stage column classes: In progress gets a header marker, Done a faint tint. */
const stageCol: Record<Stage, string | undefined> = { todo: undefined, doing: s.colDoing, done: s.colDone };

export function LanesView({ data, tasks, showTags, onOpen, subjectFilter, recentDone = [], tagFilter = [] }: ViewProps) {
  const reduce = useReducedMotion();
  const all = useMemo(() => [...tasks, ...recentDone], [tasks, recentDone]);
  const byId = useById(all);

  const lanes: Lane[] = useMemo(() => {
    const subs = subjectFilter ? data.subjects.filter((x) => x.id === subjectFilter) : data.subjects;
    const out: Lane[] = subs.map((x) => ({ key: x.id, name: x.name, color: x.color }));
    if (!out.length || all.some((t) => !t.subject_id || !data.subjectById[t.subject_id])) out.push({ key: NONE, name: "No subject", color: null });
    return out;
  }, [data.subjects, data.subjectById, subjectFilter, all]);

  const base: Columns = useMemo(() => {
    const cols: Columns = {};
    for (const l of lanes) for (const st of STAGES) cols[cellId(l.key, st.value)] = [];
    for (const t of [...all].sort(byManualOrder)) {
      const lane = t.subject_id && data.subjectById[t.subject_id] ? t.subject_id : NONE;
      cols[cellId(lane, t.stage)]?.push(t.id);
    }
    return cols;
  }, [lanes, all, data.subjectById]);

  const commit = useCallback(async (r: MoveResult) => {
    const t = byId[r.id];
    const { lane, stage } = parseCell(r.to);
    const subject_id = lane === NONE ? null : lane;
    const patch = t && (t.stage !== stage || t.subject_id !== subject_id) ? updateTodo(r.id, { stage, subject_id }) : null;
    await commitMove(r, byId, patch);
  }, [byId]);

  const { columns, activeId, contextProps, dropAnimation } = useKanbanDnd(base, commit, data.reload);

  // Collapsed lanes, persisted.
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => { void getSetting<string[]>("todos.lanesCollapsed", []).then(setCollapsed); }, []);
  const saveCollapsed = (next: string[]) => { setCollapsed(next); void setSetting("todos.lanesCollapsed", next); };
  const toggleLane = (key: string) => saveCollapsed(collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key]);
  const allCollapsed = lanes.length > 0 && lanes.every((l) => collapsed.includes(l.key));

  const stageCount = (st: Stage) => lanes.reduce((n, l) => n + (columns[cellId(l.key, st)]?.length ?? 0), 0);
  const active = activeId ? byId[activeId] : null;

  return (
    <DndContext {...contextProps}>
      <div className={s.lanesWrap}>
        <div className={s.lanesInner}>
          <div className={s.lanesBar}>
            <span className={s.hint}>Drag cards between cells · Space to pick up, arrows to move · 1 2 3 set a focused card's stage</span>
            <Button size="sm" variant="ghost" onClick={() => saveCollapsed(allCollapsed ? [] : lanes.map((l) => l.key))}>
              {allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
              {allCollapsed ? "Expand all" : "Collapse all"}
            </Button>
          </div>

          <div className={s.frame}>
            <div className={cx(s.grid3, s.stageHead)}>
              {STAGES.map((st) => (
                <div key={st.value} className={cx(s.stageName, stageCol[st.value])}>
                  <StageIcon stage={st.value} className={s.stageIcon} />
                  <span>{st.label}</span>
                  {st.value === "done" && <span className={s.stageSub}>7 days</span>}
                  <span className={s.count}>{stageCount(st.value)}</span>
                </div>
              ))}
            </div>

            {lanes.map((lane) => {
              const isCollapsed = collapsed.includes(lane.key);
              const counts = STAGES.map((st) => columns[cellId(lane.key, st.value)]?.length ?? 0);
              const total = counts[0] + counts[1] + counts[2];
              return (
                <section key={lane.key} className={s.lane} aria-label={lane.name}>
                  <button type="button" className={cx(s.grid3, s.laneHead)} aria-expanded={!isCollapsed} onClick={() => toggleLane(lane.key)}>
                    {STAGES.map((st, i) => (
                      <span key={st.value} className={cx(s.laneHeadCell, stageCol[st.value])}>
                        {i === 0 && (
                          <>
                            <ChevronRight size={14} className={cx(s.chev, !isCollapsed && s.chevOpen)} />
                            {lane.color ? <ColorDot color={lane.color} /> : <span className={s.noDot} />}
                            <span className={s.laneName}>{lane.name}</span>
                            <span className={s.progress}>{counts[2]}/{total} done</span>
                            {total > 0 && (
                              <span className={s.progressBar} aria-hidden>
                                <span style={{ width: `${(counts[2] / total) * 100}%` }} />
                              </span>
                            )}
                          </>
                        )}
                        {isCollapsed && counts[i] > 0 && <span className={s.laneCount} aria-hidden>{counts[i]}</span>}
                      </span>
                    ))}
                  </button>
                  <AnimatePresence initial={false}>
                    {!isCollapsed && (
                      <motion.div key="body" className={s.laneBodyClip}
                        initial={reduce ? false : { height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
                        <div className={s.grid3}>
                          {STAGES.map((st) => {
                            const id = cellId(lane.key, st.value);
                            const ids = columns[id] ?? [];
                            return (
                              <DropZone key={id} id={id} className={cx(s.cell, stageCol[st.value])} label={`${lane.name}, ${st.label}`}>
                                <SortableContext id={id} items={ids} strategy={rectSortingStrategy}>
                                  {ids.map((tid) => byId[tid] && (
                                    <SortableTaskCard key={tid} task={byId[tid]} data={data} showTags={showTags} onOpen={onOpen} hideSubject />
                                  ))}
                                </SortableContext>
                                <InlineAdd label={`Add to ${lane.name} · ${st.label}`} onCreate={(title) =>
                                  createFromText(title, { stage: st.value, subjectId: lane.key === NONE ? null : lane.key }, tagFilter)} />
                              </DropZone>
                            );
                          })}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </section>
              );
            })}
          </div>
        </div>
      </div>
      <DragOverlay dropAnimation={dropAnimation}>
        {active ? <TaskCard task={active as Todo} data={data} showTags={showTags} onOpen={() => {}} hideSubject dragging focusable={false} /> : null}
      </DragOverlay>
    </DndContext>
  );
}
