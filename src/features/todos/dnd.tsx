/**
 * Shared kanban drag-and-drop for Lanes and Board: multi-container sortable lists (dnd-kit),
 * an optimistic column layout held until the writes land, a sortable TaskCard and the inline adder.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  closestCenter, closestCorners, getFirstCollision, KeyboardSensor, PointerSensor, pointerWithin, rectIntersection,
  useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent,
  type DragStartEvent, type DropAnimation, type UniqueIdentifier, useDndContext,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { motion } from "motion/react";
import { ease, SCREEN_SETTLE_MS, spring, useReduceMotion } from "../../lib/motion";
import { Plus } from "lucide-react";
import { cx } from "../../components/ui";
import { toast } from "../../app/contextMenu";
import { createTodo, setSortOrders, type Todo, type TodoInput } from "./repo";
import { ensureTag } from "./subjects";
import { TaskCard, taskAriaLabel, type TaskCardProps } from "./TaskCard";
import { handleStageKey } from "./StageActions";
import s from "./dnd.module.css";
import { sfx } from "../../lib/sfx";

/** container id → ordered task ids. */
export type Columns = Record<string, string[]>;

export interface MoveResult {
  /** The final layout after the drop. */
  next: Columns;
  id: string;
  /** Container the card started in, and where it landed. */
  from: string;
  to: string;
}

/** Cells are sorted by manual order (sort_order) so drag-reordering sticks. */
export const byManualOrder = (a: Todo, b: Todo) => a.sort_order - b.sort_order || a.created_at - b.created_at;

/**
 * Sort_order writes after `moved` landed in `ids` (the target cell, in its new order). Only the moved card
 * gets a new value: the midpoint between its neighbours (or one step past an end). If its neighbours leave
 * no gap, the target cell alone is renumbered, keeping the cell's existing range.
 */
export function sortOrderWrites(ids: string[], byId: Record<string, Todo>, moved: string): { id: string; sort_order: number }[] {
  const i = ids.indexOf(moved);
  if (i < 0 || !byId[moved]) return [];
  const prev = i > 0 ? byId[ids[i - 1]]?.sort_order : undefined;
  const next = i < ids.length - 1 ? byId[ids[i + 1]]?.sort_order : undefined;
  let value: number | null;
  if (prev === undefined && next === undefined) value = byId[moved].sort_order;
  else if (prev === undefined) value = next! - 1;
  else if (next === undefined) value = prev + 1;
  else value = next - prev > 1e-6 ? (prev + next) / 2 : null;
  if (value !== null) return value === byId[moved].sort_order ? [] : [{ id: moved, sort_order: value }];
  // No gap: renumber this cell only, from its lowest existing value, in the new order.
  const others = ids.filter((x) => x !== moved).map((x) => byId[x]?.sort_order ?? 0);
  const start = Math.min(...others);
  return ids.flatMap((id, k) => (byId[id] && byId[id].sort_order !== start + k ? [{ id, sort_order: start + k }] : []));
}

// True while a drag is in progress, so global Esc handlers (detail panel) leave the cancel to dnd-kit.
let dragging = false;
export const isDragging = () => dragging;
export const setDragging = (v: boolean) => { dragging = v; };

// A click right after a drop shouldn't open the detail panel.
let lastDropAt = 0;
export const recentlyDropped = () => Date.now() - lastDropAt < 250;

export function useKanbanDnd(base: Columns, commit: (r: MoveResult) => Promise<void>, reload: () => Promise<void>) {
  const [override, setOverride] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const columns = override ?? base;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const origin = useRef<string | null>(null);
  const lastOver = useRef<UniqueIdentifier | null>(null);
  const reduce = useReduceMotion();
  useState(markBoardMounted);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const findContainer = useCallback((id: UniqueIdentifier | undefined | null): string | null => {
    if (id == null) return null;
    const cols = columnsRef.current;
    const key = String(id);
    if (key in cols) return key;
    return Object.keys(cols).find((c) => cols[c].includes(key)) ?? null;
  }, []);

  /** Pointer: the cell under the pointer, then the closest card in it. Keyboard: closest corners. */
  const collisionDetection: CollisionDetection = useCallback((args) => {
    const cols = columnsRef.current;
    const hits = args.pointerCoordinates
      ? (() => { const p = pointerWithin(args); return p.length ? p : rectIntersection(args); })()
      : closestCorners(args);
    let overId = getFirstCollision(hits, "id");
    if (overId != null) {
      const key = String(overId);
      if (key in cols && cols[key].length) {
        const inCell = args.droppableContainers.filter((c) => c.id !== overId && cols[key].includes(String(c.id)));
        overId = closestCenter({ ...args, droppableContainers: inCell })[0]?.id ?? overId;
      }
      lastOver.current = overId;
      return [{ id: overId }];
    }
    return lastOver.current != null ? [{ id: lastOver.current }] : [];
  }, []);

  const onDragStart = useCallback(({ active }: DragStartEvent) => {
    origin.current = findContainer(active.id);
    dragging = true;
    setActiveId(String(active.id));
    setOverride(columnsRef.current);
  }, [findContainer]);

  const onDragOver = useCallback(({ active, over }: DragOverEvent) => {
    if (!over) return;
    const from = findContainer(active.id);
    const to = findContainer(over.id);
    if (!from || !to || from === to) return;
    setOverride((prev) => {
      const cols = prev ?? columnsRef.current;
      const src = cols[from].filter((x) => x !== String(active.id));
      const dst = cols[to].filter((x) => x !== String(active.id));
      const overIdx = dst.indexOf(String(over.id));
      let at = dst.length;
      if (overIdx >= 0) {
        // Insert after the hovered card when the dragged card's centre is past its centre: horizontally
        // when it sits beside it (Lanes cells lay cards out in a grid), vertically otherwise.
        const r = active.rect.current.translated;
        let after = false;
        if (r) {
          const dx = r.left + r.width / 2 - (over.rect.left + over.rect.width / 2);
          const dy = r.top + r.height / 2 - (over.rect.top + over.rect.height / 2);
          after = Math.abs(dx) > over.rect.width / 2 && Math.abs(dy) < over.rect.height / 2 ? dx > 0 : dy > 0;
        }
        at = overIdx + (after ? 1 : 0);
      }
      dst.splice(at, 0, String(active.id));
      return { ...cols, [from]: src, [to]: dst };
    });
  }, [findContainer]);

  const finish = useCallback(() => { window.setTimeout(() => { dragging = false; }); setActiveId(null); lastOver.current = null; lastDropAt = Date.now(); }, []);

  const onDragEnd = useCallback(({ active, over }: DragEndEvent) => {
    const id = String(active.id);
    const from = origin.current;
    const to = findContainer(over?.id) ?? findContainer(id);
    finish();
    let next = columnsRef.current;
    if (to && over) {
      const items = next[to];
      const a = items.indexOf(id);
      const b = items.indexOf(String(over.id));
      if (a >= 0 && b >= 0 && a !== b) next = { ...next, [to]: arrayMove(items, a, b) };
    }
    const landed = findContainer(id);
    const unchanged = !from || !landed || (from === landed && base[from]?.join() === next[from]?.join());
    if (unchanged) { setOverride(null); return; }
    setOverride(next);
    void (async () => {
      try { await commit({ next, id, from, to: landed }); } catch (e) { console.error("Move failed", e); }
      try { await reload(); } finally { setOverride(null); }
    })();
  }, [base, commit, reload, findContainer, finish]);

  const onDragCancel = useCallback(() => { finish(); setOverride(null); }, [finish]);

  const dropAnimation: DropAnimation | null = reduce ? null : { duration: 220, easing: `cubic-bezier(${ease.out.join(", ")})` };

  return {
    columns, activeId, findContainer,
    contextProps: { sensors, collisionDetection, onDragStart, onDragOver, onDragEnd, onDragCancel },
    dropAnimation,
  };
}

/** Write a finished move: the field patch (if the card changed container) and the target cell's order. */
export async function commitMove(r: MoveResult, byId: Record<string, Todo>, patch: Promise<void> | null) {
  if (patch) await patch;
  await setSortOrders(sortOrderWrites(r.next[r.to] ?? [], byId, r.id));
}

/** A droppable cell / column body. */
export function DropZone({ id, className, children, label }: { id: string; className?: string; children: ReactNode; label?: string }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return <div ref={setNodeRef} className={cx(className, isOver && s.over)} data-over={isOver || undefined} aria-label={label}>{children}</div>;
}

// Cards that mount within this window after a board mounts appear without an entrance (first paint, view switch).
let boardMountedAt = 0;
export const markBoardMounted = () => { boardMountedAt = Date.now(); };

/**
 * Layout motion for a draggable card, on a wrapper *inside* the element dnd-kit transforms. While any drag is
 * active, layout / layoutId are off so motion never fights dnd-kit's transforms; otherwise cards glide when
 * siblings are added / removed / reordered, glide across cells (layoutId) when their stage changes by key or
 * button, and new cards fade/scale in.
 */
export function CardMotion({ id, children }: { id: string; children: ReactNode }) {
  const { active } = useDndContext();
  const reduce = useReduceMotion();
  // Layout animation stays off until the screen transition + first data load have settled; otherwise every
  // card "corrects" its position while the page fades in (visible jitter on entering Todos).
  const [settled, setSettled] = useState(() => Date.now() - boardMountedAt > SCREEN_SETTLE_MS);
  useEffect(() => {
    if (settled) return;
    const t = window.setTimeout(() => setSettled(true), Math.max(0, SCREEN_SETTLE_MS - (Date.now() - boardMountedAt)));
    return () => window.clearTimeout(t);
  }, [settled]);
  const live = !active && !reduce && settled;
  const [fresh] = useState(() => !active && Date.now() - boardMountedAt > 600);
  return (
    <motion.div
      layout={live ? "position" : false}
      layoutId={live ? `card-${id}` : undefined}
      initial={fresh && !reduce ? { opacity: 0, scale: 0.97 } : false}
      animate={{ opacity: 1, scale: 1 }}
      transition={spring.snappy}
    >
      {children}
    </motion.div>
  );
}

/**
 * A TaskCard that drags (whole card, 5px threshold) and picks up with Space. Enter opens it;
 * 1 / 2 / 3 and [ / ] change its stage. The stage buttons inside stop their own pointer/key events,
 * so pressing one never reaches these drag listeners.
 */
export function SortableTaskCard(props: Omit<TaskCardProps, "dragging">) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.task.id });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    listeners?.onKeyDown?.(e);
    if (isDragging || e.defaultPrevented || e.target !== e.currentTarget) return;
    if (e.key === "Enter") { e.preventDefault(); props.onOpen(props.task.id); return; }
    handleStageKey(e, props.task);
  };
  return (
    <div ref={setNodeRef} className={cx(s.sortable, isDragging && s.ghost)}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes} {...listeners} onKeyDown={onKeyDown}
      data-task-focus={props.task.id}
      aria-roledescription="Task card. Space to pick up, arrows to move, Enter to open, 1 2 3 to set stage"
      aria-keyshortcuts="1 2 3 [ ]"
      aria-label={taskAriaLabel(props.task, props.data)}>
      <CardMotion id={props.task.id}>
        <TaskCard {...props} focusable={false} onOpen={(id) => { if (!recentlyDropped()) props.onOpen(id); }} />
      </CardMotion>
    </div>
  );
}

/** Pull `#tag` words out of a typed title. */
export function parseTitle(raw: string): { title: string; tags: string[] } {
  const tags: string[] = [];
  const title = raw.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (_, sp: string, t: string) => { tags.push(t); return sp; })
    .replace(/\s+/g, " ").trim();
  return { title: title || raw.trim(), tags };
}

/** Create a task from inline-add text (`#tags` become tags; `extraTags` are added too). */
export async function createFromText(raw: string, input: Omit<TodoInput, "title" | "tagIds">, extraTags: string[] = []) {
  const { title, tags } = parseTitle(raw);
  if (!title) return;
  const tagIds = new Set(extraTags);
  for (const t of tags) tagIds.add((await ensureTag(t)).id);
  await createTodo({ ...input, title, tagIds: [...tagIds] });
  sfx("pop");
}

/**
 * Quiet "+" that becomes an input. Enter creates and keeps the input open for the next one;
 * Esc (or blurring while empty) closes it.
 */
export function InlineAdd({ onCreate, label = "Add task", variant = "quiet" }: {
  onCreate: (title: string) => Promise<void>; label?: string; variant?: "quiet" | "footer";
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) ref.current?.focus(); }, [open]);

  const submit = async () => {
    const v = value.trim();
    if (!v || busy) return;
    setBusy(true);
    try { await onCreate(v); setValue(""); }
    catch (e) { console.error("Create failed", e); toast("Couldn't add the task"); }
    finally { setBusy(false); ref.current?.focus(); }
  };

  if (!open) {
    return (
      <button type="button" className={cx(s.addBtn, variant === "footer" && s.addFooter)} onClick={() => setOpen(true)} aria-label={label} data-add-task>
        <Plus size={14} />{variant === "footer" && <span>{label}</span>}
      </button>
    );
  }
  return (
    <input ref={ref} className={s.addInput} value={value} placeholder="Task name, #tag · Enter" aria-label={label} data-add-task
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); void submit(); }
        if (e.key === "Escape") { e.preventDefault(); setValue(""); setOpen(false); }
      }}
      onBlur={() => { if (!value.trim()) setOpen(false); }} />
  );
}

/** id → Todo over a list. */
export const useById = (list: Todo[]) => useMemo(() => Object.fromEntries(list.map((t) => [t.id, t])) as Record<string, Todo>, [list]);
