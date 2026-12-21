/**
 * Today's card layout: user-arranged columns (layout.ts holds the model, "today.layout").
 *
 * Rendering: every card lives in ONE CSS grid (1px auto rows; each slot spans its measured height; explicit
 * grid-column; dense flow), so a card changing column is a style change + DOM move, never a remount: drafts,
 * scroll positions and timers survive and motion's `layout` can glide it. Spans are written straight from a
 * ResizeObserver, so neighbours track an expanding card frame by frame without React renders.
 *
 * Drag: a 5px threshold separates drag from click. A static clone rides under the pointer 1:1 (DragOverlay, soft
 * shadow, no scale) and the card's own slot stays behind as a dashed placeholder. Where it lands is computed
 * here from layout geometry, not from dnd-kit collisions: the column under the pointer's x, then "before the first
 * card whose layout midpoint is below the pointer". Layout boxes (offsetTop, ignoring in-flight transforms) give a
 * built-in hysteresis of one card height, so tall-over-short can't oscillate. Empty columns show a drop zone.
 * Keyboard (grip: Space, arrows, Space / Esc) moves the card itself, no overlay.
 *
 * Motion rules applied on Today (see also collapse.tsx, Today.module.css):
 *   - Springs with bounce 0 for all UI movement (spring.default 0.3s for layout/height, spring.snappy 0.2s for small
 *     things); they start from the current value, so every motion is interruptible mid-flight.
 *   - transform / opacity only, except the card body's height, which is clipped (overflow hidden while moving) and
 *     the only height animation. Siblings follow it through grid spans, not their own animations.
 *   - One entrance per container: header + day strip rise once; the card grid fades in as a group, cards don't
 *     each run their own entrance (that used to double up with hide/show).
 *   - Layout animation only after the view settles (SETTLE_MS) and never while a gutter is dragged.
 *   - Exits are faster than entrances (dur.quick, ease-out). No scale on cards or panels; press feedback ≤ 3%.
 *   - Reduced motion (OS or Settings): movement drops to instant, opacity fades stay.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode, type Ref } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  defaultDropAnimationSideEffects, DndContext, DragOverlay, getClientRect, KeyboardSensor, PointerSensor, useDraggable,
  useSensor, useSensors, type DragStartEvent, type DropAnimation, type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { dur, ease, spring, useReduceMotion } from "../../lib/motion";
import { cx } from "../../components/ui";
import { CARDS, useCardOpen, useHiddenCards, useTodayPrefsReady } from "./collapse";
import { baseColumns, equalWidths, liveView, moveCard, saveLayout, stackInto, toSaved, useLayout } from "./layout";
import s from "./Today.module.css";

const GAP = 14;
const SETTLE_MS = 450;
const ZONE_H = 96;
const label = (id: string) => CARDS.find((c) => c.id === id)?.label ?? id;
const noCollisions = () => [];
const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

/** Auto: 1 / 2 / 3 at ≥760 / ≥1360. A chosen count is honoured down to ~300px per column, then stacks. */
const fitAuto = (w: number) => (w >= 1360 ? 3 : w >= 760 ? 2 : 1);
const fitMax = (w: number) => (w >= 960 ? 3 : w >= 620 ? 2 : 1);

// Last measured grid width, kept across visits: Today then lays out its real columns in its very first
// frame instead of mounting as one column and reflowing to three in the middle of the screen transition.
let lastGridW = 0;

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(lastGridW);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!lastGridW) setW((lastGridW = el.clientWidth)); // first visit only: a forced layout is unavoidable
    const ro = new ResizeObserver(([e]) => setW((lastGridW = e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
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

const tracksOf = (w: number[]) => w.map((r) => `minmax(0, ${r}fr)`).join(" ");
/** CSS vars for the grid: track template and each gutter's position as a fraction of the track space. */
function gridVars(w: number[]): Record<string, string | number> {
  const sum = w.reduce((a, b) => a + b, 0);
  const vars: Record<string, string | number> = { "--tracks": tracksOf(w) };
  let acc = 0;
  w.slice(0, -1).forEach((r, j) => { acc += r; vars[`--g${j}`] = acc / sum; });
  return vars;
}

export function CardGrid({ cards }: { cards: Record<string, ReactNode> }) {
  const ready = useTodayPrefsReady();
  const { layout } = useLayout();
  const hidden = useHiddenCards();
  const reduce = useReduceMotion();
  const gridRef = useRef<HTMLDivElement>(null);
  const width = useWidth(gridRef);
  const spans = useSpanObserver();

  const count = layout?.count ?? "auto";
  const d = width ? (count === "auto" ? fitAuto(width) : Math.min(count, fitMax(width))) : 1;
  const base = useMemo(() => baseColumns(layout, d), [layout, d]);
  const { cols: shown, groups } = useMemo(() => stackInto(base, d), [base, d]);
  useEffect(() => { liveView.base = base; }, [base]);
  const ownWidths = d >= 2 && d === base.length;
  const widths = ownWidths && layout?.widths?.length === d ? layout.widths : equalWidths(d);

  // ---- drag state (draft is the shown arrangement while dragging; refs mirror it for event handlers) ----
  const [draft, setDraftState] = useState<string[][] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<"pointer" | "keyboard">("pointer");
  const [announce, setAnnounce] = useState("");
  const draftRef = useRef<string[][] | null>(null);
  const activeRef = useRef<string | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const raf = useRef(0);
  const setDraft = (next: string[][] | null) => { draftRef.current = next; setDraftState(next); };

  const visible = useMemo(() => new Set(Object.keys(cards).filter((id) => !hidden.has(id))), [cards, hidden]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Layout animation waits until the page has entered and settled.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const t = window.setTimeout(() => setSettled(true), SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [ready]);
  const layoutOn = settled && !reduce;
  const fadeIn = useRef(!ready).current;

  const view = draft ?? shown;

  /** Pointer drag: put the card where the pointer is. */
  const retarget = useCallback(() => {
    raf.current = 0;
    const a = activeRef.current, p = pointer.current, grid = gridRef.current, cur = draftRef.current;
    if (!a || !p || !grid || !cur) return;
    const g = grid.getBoundingClientRect();
    const x = p.x - g.left, y = p.y - g.top;
    const tracks = getComputedStyle(grid).gridTemplateColumns.split(" ").map(parseFloat).filter((n) => !Number.isNaN(n));
    let col = 0, acc = 0;
    for (; col < tracks.length - 1; col++) {
      if (x < acc + tracks[col] + GAP / 2) break;
      acc += tracks[col] + GAP;
    }
    col = Math.min(col, cur.length - 1);
    let before: string | null = null;
    for (const id of cur[col]) {
      if (id === a || !visibleRef.current.has(id)) continue;
      const el = grid.querySelector<HTMLElement>(`[data-today-card="${id}"]`);
      if (el && el.offsetTop + el.offsetHeight / 2 > y) { before = id; break; }
    }
    const next = moveCard(cur, a, col, before);
    if (next !== cur) setDraft(next);
  }, []);
  const schedule = useCallback(() => { if (!raf.current) raf.current = requestAnimationFrame(retarget); }, [retarget]);

  useEffect(() => {
    if (!activeId || mode !== "pointer") return;
    const move = (e: PointerEvent) => { pointer.current = { x: e.clientX, y: e.clientY }; schedule(); };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("scroll", schedule, { capture: true, passive: true }); // auto-scroll moves cards under a still pointer
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("scroll", schedule, { capture: true });
      cancelAnimationFrame(raf.current); raf.current = 0;
    };
  }, [activeId, mode, schedule]);

  /** Keyboard drag: arrows move within / across columns. */
  const keyMove = useRef<(code: string) => void>(() => {});
  keyMove.current = (code) => {
    const cur = draftRef.current, a = activeRef.current;
    if (!cur || !a) return;
    const vis = (c: string[]) => c.filter((id) => visibleRef.current.has(id));
    const c = cur.findIndex((col) => col.includes(a));
    const v = vis(cur[c]), i = v.indexOf(a);
    let col = c, before: string | null;
    if (code === "ArrowUp") { if (i <= 0) return; before = v[i - 1]; }
    else if (code === "ArrowDown") { if (i >= v.length - 1) return; before = v[i + 2] ?? null; }
    else {
      col = c + (code === "ArrowLeft" ? -1 : 1);
      if (col < 0 || col >= cur.length) return;
      before = vis(cur[col])[i] ?? null;
    }
    const next = moveCard(cur, a, col, before);
    if (next === cur) return;
    setDraft(next);
    const pos = vis(next[col]).indexOf(a) + 1;
    setAnnounce(`${label(a)}: column ${col + 1} of ${next.length}, position ${pos}.`);
  };
  const coordinateGetter: KeyboardCoordinateGetter = (event) => {
    if (!ARROWS.includes(event.code)) return undefined;
    event.preventDefault();
    keyMove.current(event.code);
    return undefined;
  };
  // Keep the keyboard-moved card in view.
  useEffect(() => {
    if (mode !== "keyboard" || !activeId || !draft) return;
    gridRef.current?.querySelector(`[data-today-card="${activeId}"]`)?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [draft, activeId, mode, reduce]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const id = String(active.id);
    const kb = typeof KeyboardEvent !== "undefined" && activatorEvent instanceof KeyboardEvent;
    setMode(kb ? "keyboard" : "pointer");
    if (!kb && activatorEvent instanceof PointerEvent) pointer.current = { x: activatorEvent.clientX, y: activatorEvent.clientY };
    activeRef.current = id;
    setActiveId(id);
    setDraft(shown.map((c) => [...c]));
    setAnnounce(`Picked up ${label(id)}. ${kb ? "Arrow keys move it, Space drops, Escape cancels." : ""}`);
  };
  const finish = (commit: boolean) => {
    const a = activeRef.current, cur = draftRef.current;
    if (commit && a && cur && JSON.stringify(cur) !== JSON.stringify(shown)) {
      const saved = toSaved(cur, base, groups, a);
      saveLayout({ columns: saved, count, widths: saved.length === base.length ? layout?.widths : undefined });
    }
    if (a) setAnnounce(commit ? `${label(a)} dropped.` : `Moving ${label(a)} cancelled.`);
    activeRef.current = null;
    pointer.current = null;
    setDraft(null);
    setActiveId(null);
    swallowNextClick();
  };

  // ---- gutter resize: written straight to CSS vars while dragging (no renders, no layout animation), saved on release ----
  const startResize = (e: RPointerEvent<HTMLDivElement>, j: number) => {
    const grid = gridRef.current;
    if (!grid || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const w0 = [...widths], sum = w0.reduce((a, b) => a + b, 0);
    const space = grid.clientWidth - GAP * (d - 1);
    const min = (sum / d) * 0.5, pair = w0[j] + w0[j + 1];
    let next = w0;
    const x0 = e.clientX;
    const apply = (w: number[]) => Object.entries(gridVars(w)).forEach(([k, v]) => grid.style.setProperty(k, String(v)));
    const move = (ev: PointerEvent) => {
      const a = Math.min(pair - min, Math.max(min, w0[j] + ((ev.clientX - x0) / space) * sum));
      next = [...w0];
      next[j] = a; next[j + 1] = pair - a;
      apply(next);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      handle.removeAttribute("data-active");
      if (next !== w0) saveLayout({ columns: base, count, widths: next.map((r) => Math.round(r * 1000) / 1000) });
    };
    handle.setAttribute("data-active", "");
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const resetWidths = () => saveLayout({ columns: base, count, widths: undefined });

  const dropAnimation: DropAnimation | null = reduce || mode === "keyboard" ? null : {
    duration: 240,
    easing: "cubic-bezier(0.23, 1, 0.32, 1)",
    sideEffects: (p) => {
      p.dragOverlay.node.dataset.dropping = "";
      return defaultDropAnimationSideEffects({ styles: { active: { opacity: "0" } } })(p);
    },
  };

  const slots = view.flatMap((col, j) => col.filter((id) => visible.has(id)).map((id) => ({ id, col: j })));
  const emptyCols = view.map((col, j) => (col.some((id) => visible.has(id)) ? -1 : j)).filter((j) => j >= 0);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={noCollisions}
      measuring={{ draggable: { measure: (el) => getClientRect(el, { ignoreTransform: true }) } }}
      autoScroll={{ threshold: { x: 0, y: 0.12 }, acceleration: 8 }}
      onDragStart={onDragStart}
      onDragEnd={() => finish(true)}
      onDragCancel={() => finish(false)}
      accessibility={{ announcements: { onDragStart: () => undefined, onDragOver: () => undefined, onDragMove: () => undefined, onDragEnd: () => undefined, onDragCancel: () => undefined } }}
    >
      <motion.div
        ref={gridRef}
        className={s.grid}
        data-dragging={activeId ? "" : undefined}
        style={{ ...gridVars(widths), ["--cols" as string]: d }}
        initial={fadeIn ? { opacity: 0 } : false}
        animate={{ opacity: ready ? 1 : 0 }}
        transition={{ duration: dur.panel, ease: ease.out }}
      >
        {ready && (
          <AnimatePresence initial={false} mode="popLayout">
            {slots.map(({ id, col }) => (
              <Slot key={id} id={id} column={col + 1} layoutOn={layoutOn}
                state={activeId !== id ? undefined : mode === "pointer" ? "placeholder" : "lifted"} spans={spans}>
                {cards[id]}
              </Slot>
            ))}
          </AnimatePresence>
        )}
        {ready && emptyCols.map((j) => (
          <div key={`zone${j}`} className={s.dropZone} style={{ gridColumn: j + 1, gridRow: `1 / span ${ZONE_H}` }} aria-hidden>
            Drag a card here
          </div>
        ))}
        {ready && ownWidths && !activeId && widths.slice(0, -1).map((_, j) => (
          <div key={`gut${j}`} className={s.gutter} role="separator" aria-orientation="vertical" title="Drag to resize columns · double-click to even out"
            style={{ left: `calc((100% - ${GAP * (d - 1)}px) * var(--g${j}) + ${GAP * j}px)` }}
            onPointerDown={(e) => startResize(e, j)} onDoubleClick={resetWidths} />
        ))}
      </motion.div>
      <div aria-live="assertive" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>{announce}</div>
      <DragOverlay dropAnimation={dropAnimation}>
        {activeId && mode === "pointer" ? <DragClone id={activeId} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function Slot({ id, column, layoutOn, state, spans, children, ref: outerRef }: {
  id: string; column: number; layoutOn: boolean; state?: "placeholder" | "lifted"; spans: ResizeObserver | null; children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners } = useDraggable({ id });
  const [isOpen] = useCardOpen(id);
  const reduce = useReduceMotion();
  const node = useRef<HTMLDivElement | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (node.current && spans) spans.unobserve(node.current);
    node.current = el;
    setNodeRef(el);
    if (typeof outerRef === "function") outerRef(el);
    else if (outerRef) outerRef.current = el;
    if (el && spans) spans.observe(el);
  }, [setNodeRef, spans, outerRef]);

  // A collapsed card is draggable from anywhere (5px threshold keeps click-to-open); an open card only by its grip.
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (isOpen || (e.target as HTMLElement).closest("[data-card-grip]")) return;
    listeners?.onPointerDown?.(e);
  };

  return (
    <motion.div
      ref={ref}
      data-today-card={id}
      className={cx(s.slot, state === "placeholder" && s.slotActive, state === "lifted" && s.slotLifted)}
      style={{ gridColumn: column }}
      layout={layoutOn ? "position" : false}
      transition={reduce ? { duration: 0 } : spring.default}
      initial={{ opacity: 0, y: reduce ? 0 : 6 }}
      animate={{ opacity: 1, y: 0, transition: { opacity: { duration: dur.base, ease: ease.out }, y: reduce ? { duration: 0 } : spring.default } }}
      exit={{ opacity: 0, y: reduce ? 0 : -4, transition: { duration: dur.quick, ease: ease.out } }}
      onPointerDown={onPointerDown}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        className={s.grip}
        data-card-grip
        {...attributes}
        aria-roledescription="movable card"
        aria-label={`Move ${label(id)}. Space to pick up, arrow keys to move between positions and columns, Space to drop.`}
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
