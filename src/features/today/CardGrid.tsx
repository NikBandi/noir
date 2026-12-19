/**
 * Today's card layout: a masonry of 1 / 2 / 3 columns (grid width ≥760 / ≥1360). Cards are dealt round-robin in
 * the saved order ("today.cardOrder"); dragging reorders them.
 *
 * All slots share one CSS grid (1px auto rows, each slot spans its measured height, grid-auto-flow: dense) so a card
 * changing column is a style change, not a remount: drafts, scroll positions and timers survive, and motion's
 * `layout` can glide it. Spans are written straight from a ResizeObserver, so neighbours track an expanding card
 * frame by frame without React renders (and without fighting layout animations).
 *
 * Drag: the order updates live while dragging (siblings glide), a DOM clone of the card rides in DragOverlay with a
 * soft shadow, and the drop springs it into its slot. Layout animation only runs once the view has settled
 * (same idea as SETTLE_MS in todos/dnd.tsx).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  closestCenter, defaultDropAnimationSideEffects, DndContext, DragOverlay, getClientRect, KeyboardSensor, MeasuringStrategy,
  PointerSensor, pointerWithin, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent,
  type DragStartEvent, type DropAnimation,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, type SortingStrategy } from "@dnd-kit/sortable";
import { GripVertical } from "lucide-react";
import { dur, ease, spring, useReduceMotion } from "../../lib/motion";
import { cx } from "../../components/ui";
import { CARDS, setCardOrder, useCardOpen, useCardOrder, useHiddenCards, useTodayPrefsReady } from "./collapse";
import s from "./Today.module.css";

const GAP = 14;
const SETTLE_MS = 450;
/** dnd-kit computes no shifting transforms: the order itself changes while dragging and motion glides the cards. */
const noStrategy: SortingStrategy = () => null;
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCenter(args);
};
const label = (id: string) => CARDS.find((c) => c.id === id)?.label ?? id;

function useColumns(ref: React.RefObject<HTMLElement | null>) {
  const [cols, setCols] = useState(1);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = (w: number) => setCols(w >= 1360 ? 3 : w >= 760 ? 2 : 1);
    fit(el.clientWidth);
    const ro = new ResizeObserver(([e]) => fit(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return cols;
}

/** Each slot spans as many 1px rows as it is tall (+ the gap). Written directly, before paint. */
function useSpanObserver() {
  const ro = useRef<ResizeObserver | null>(null);
  if (!ro.current && typeof ResizeObserver !== "undefined") {
    ro.current = new ResizeObserver((entries) => {
      for (const e of entries) {
        const h = e.borderBoxSize?.[0]?.blockSize ?? (e.target as HTMLElement).offsetHeight;
        (e.target as HTMLElement).style.gridRowEnd = `span ${Math.max(1, Math.ceil(h) + GAP)}`;
      }
    });
  }
  useEffect(() => () => ro.current?.disconnect(), []);
  return ro.current;
}

export function CardGrid({ cards }: { cards: Record<string, ReactNode> }) {
  const ready = useTodayPrefsReady();
  const saved = useCardOrder();
  const hidden = useHiddenCards();
  const reduce = useReduceMotion();
  const gridRef = useRef<HTMLDivElement>(null);
  const cols = useColumns(gridRef);
  const spans = useSpanObserver();

  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const lastSwap = useRef(0);

  // Layout animation waits until the page has entered and settled.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const t = window.setTimeout(() => setSettled(true), SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [ready]);
  const layoutOn = settled && !reduce;

  const order = dragOrder ?? saved;
  const visible = order.filter((id) => !hidden.has(id) && id in cards);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragStart = ({ active }: DragStartEvent) => {
    setActiveId(String(active.id));
    setDragOrder(saved);
  };
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || active.id === over.id) return;
    // Brief guard so a card that just moved under the pointer can't immediately swap back.
    const now = performance.now();
    if (now - lastSwap.current < 120) return;
    lastSwap.current = now;
    setDragOrder((cur) => {
      const list = cur ?? saved;
      const from = list.indexOf(String(active.id)), to = list.indexOf(String(over.id));
      return from < 0 || to < 0 ? list : arrayMove(list, from, to);
    });
  };
  const finish = (commit: boolean) => {
    if (commit && dragOrder && dragOrder.join() !== saved.join()) setCardOrder(dragOrder);
    setDragOrder(null);
    setActiveId(null);
    swallowNextClick();
  };

  const dropAnimation: DropAnimation | null = reduce ? null : {
    duration: 260,
    easing: "cubic-bezier(0.23, 1, 0.32, 1)",
    sideEffects: (p) => {
      p.dragOverlay.node.dataset.dropping = "";
      return defaultDropAnimationSideEffects({ styles: { active: { opacity: "0" } } })(p);
    },
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always, measure: (el) => getClientRect(el, { ignoreTransform: true }) } }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={(_e: DragEndEvent) => finish(true)}
      onDragCancel={() => finish(false)}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) => `Picked up ${label(String(active.id))}.`,
          onDragOver: ({ active, over }) => (over ? `${label(String(active.id))} moved to the place of ${label(String(over.id))}.` : undefined),
          onDragEnd: ({ active }) => `${label(String(active.id))} dropped.`,
          onDragCancel: ({ active }) => `Moving ${label(String(active.id))} cancelled.`,
        },
      }}
    >
      <SortableContext items={visible} strategy={noStrategy}>
        <div ref={gridRef} className={s.grid} style={{ ["--cols" as string]: cols }}>
          {ready && (
            <AnimatePresence initial={false} mode="popLayout">
              {visible.map((id, i) => (
                <Slot key={id} id={id} column={(i % cols) + 1} layoutOn={layoutOn} isActive={activeId === id} spans={spans}>
                  {cards[id]}
                </Slot>
              ))}
            </AnimatePresence>
          )}
        </div>
      </SortableContext>
      <DragOverlay dropAnimation={dropAnimation}>
        {activeId ? <DragClone id={activeId} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function Slot({ id, column, layoutOn, isActive, spans, children }: {
  id: string; column: number; layoutOn: boolean; isActive: boolean; spans: ResizeObserver | null; children: ReactNode;
}) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners } = useSortable({ id });
  const [isOpen] = useCardOpen(id);
  const reduce = useReduceMotion();
  const node = useRef<HTMLDivElement | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (node.current && spans) spans.unobserve(node.current);
    node.current = el;
    setNodeRef(el);
    if (el && spans) spans.observe(el);
  }, [setNodeRef, spans]);

  // A collapsed card is draggable from anywhere (5px threshold keeps click-to-open); an open card only by its grip.
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (isOpen || (e.target as HTMLElement).closest("[data-card-grip]")) return;
    listeners?.onPointerDown?.(e);
  };

  return (
    <motion.div
      ref={ref}
      data-today-card={id}
      className={cx(s.slot, isActive && s.slotActive)}
      style={{ gridColumn: column }}
      layout={layoutOn ? "position" : false}
      transition={reduce ? { duration: 0 } : spring.default}
      initial={{ opacity: 0, y: reduce ? 0 : 6 }}
      animate={{ opacity: 1, y: 0, transition: { opacity: { duration: dur.base, ease: ease.out }, y: spring.default } }}
      exit={{ opacity: 0, y: reduce ? 0 : -4, transition: { duration: dur.quick, ease: ease.out } }}
      onPointerDown={onPointerDown}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        className={s.grip}
        data-card-grip
        {...attributes}
        aria-label={`Reorder ${label(id)}. Press space to pick up, arrow keys to move, space to drop.`}
        {...listeners}
        onClick={(e) => e.stopPropagation()}
      >
        <GripVertical size={12} aria-hidden />
      </button>
      {children}
    </motion.div>
  );
}

/** What rides under the pointer: a static clone of the card (no second React instance, so no duplicated state). */
function DragClone({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const src = document.querySelector<HTMLElement>(`[data-today-card="${id}"] > section`);
    if (!src || !host.current) return;
    const clone = src.cloneNode(true) as HTMLElement;
    clone.style.animation = "none";
    clone.removeAttribute("aria-label");
    host.current.replaceChildren(clone);
    // Keep inner scroll positions (timeline, task list) and typed text.
    const from = src.querySelectorAll<HTMLElement>("*"), to = clone.querySelectorAll<HTMLElement>("*");
    from.forEach((el, i) => {
      const c = to[i];
      if (!c) return;
      if (el.scrollTop) c.scrollTop = el.scrollTop;
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) (c as HTMLTextAreaElement).value = el.value;
    });
  }, [id]);
  return <div ref={host} className={s.dragLift} aria-hidden inert />;
}

/** The pointerup that ends a drag would otherwise click (and toggle) the card under it. */
function swallowNextClick() {
  const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener("click", stop, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}
