/**
 * Today card preferences and the pieces that animate them.
 *   - open cards     (setting "today.openCards")   every card starts collapsed; CardBody animates height.
 *   - hidden cards   (setting "today.hiddenCards") chosen in the toolbar's Cards menu.
 *   - layout         (setting "today.layout")      columns, count and widths; see layout.ts and CardGrid.tsx.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, MoreHorizontal, RotateCcw } from "lucide-react";
import { cx } from "../../components/ui";
import { getSetting, setSetting } from "../../lib/settings";
import { dur, ease, spring, useReduceMotion } from "../../lib/motion";
import { DEFAULT_COUNT, resetLayout, setColumnCount, useLayout, type ColumnCount } from "./layout";
import s from "./Today.module.css";

export const CARDS = [
  { id: "doing", label: "In progress" },
  { id: "note", label: "Quick note" },
  { id: "tasks", label: "Today's tasks" },
  { id: "timeline", label: "Timeline" },
] as const;
export type CardId = (typeof CARDS)[number]["id"];

/* ---- tiny persisted string-list store shared by every subscriber ---- */
function listStore(key: string) {
  let value: string[] = [];
  let loaded = false;
  let loading: Promise<void> | null = null;
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((f) => f());
  return {
    get: () => value,
    isLoaded: () => loaded,
    set(next: string[]) { value = next; emit(); void setSetting(key, next); },
    useValue(): string[] {
      const [, force] = useState(0);
      useEffect(() => {
        const f = () => force((n) => n + 1);
        subs.add(f);
        loading ??= getSetting<string[]>(key, []).then(
          (v) => { value = Array.isArray(v) ? v : []; loaded = true; emit(); },
          () => { loaded = true; emit(); });
        return () => { subs.delete(f); };
      }, []);
      return value;
    },
  };
}

const openStore = listStore("today.openCards");
const hiddenStore = listStore("today.hiddenCards");

/** True once open / hidden / layout have loaded, so the grid's first paint is already in its saved state (no startup animation). */
export function useTodayPrefsReady(): boolean {
  openStore.useValue(); hiddenStore.useValue();
  const { loaded } = useLayout();
  return openStore.isLoaded() && hiddenStore.isLoaded() && loaded;
}

/* ---- stagger for Expand all / Collapse all: per-card delay, valid for a moment after the click ---- */
let stagger = new Map<string, number>();
let staggerAt = 0;
const staggerFor = (id: string) => (Date.now() - staggerAt < 150 ? stagger.get(id) ?? 0 : 0);

export function useCardOpen(id: string): [boolean, () => void] {
  const ids = openStore.useValue();
  const toggle = () => {
    stagger.delete(id);
    const cur = openStore.get();
    openStore.set(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  };
  return [ids.includes(id), toggle];
}

/** Make a card visible and open (e.g. N on Today needs the Tasks card's add input). */
export function revealCard(id: CardId) {
  const hidden = hiddenStore.get();
  if (hidden.includes(id)) hiddenStore.set(hidden.filter((x) => x !== id));
  const cur = openStore.get();
  if (!cur.includes(id)) { stagger.delete(id); openStore.set([...cur, id]); }
}

function setAllOpen(v: boolean, ids: readonly string[]) {
  // Stagger top-to-bottom in what the user sees (masonry columns), not in data order.
  const cur = new Set(openStore.get());
  const changing = [...document.querySelectorAll<HTMLElement>("[data-today-card]")]
    .filter((el) => ids.includes(el.dataset.todayCard!) && cur.has(el.dataset.todayCard!) !== v)
    .map((el) => ({ id: el.dataset.todayCard!, r: el.getBoundingClientRect() }))
    .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
  stagger = new Map(changing.map((c, i) => [c.id, i * 0.03]));
  staggerAt = Date.now();
  openStore.set(v ? [...new Set([...cur, ...ids])] : [...cur].filter((x) => !ids.includes(x)));
}

/** The card's title as a disclosure button (chevron rotates when open). */
export function CardToggle({ isOpen, onToggle, children }: { isOpen: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <h2 className={s.cardTitle}>
      <button type="button" className={s.cardToggle} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); onToggle(); }}>
        <ChevronRight size={12} className={s.cardChevron} aria-hidden />
        {children}
      </button>
    </h2>
  );
}

/**
 * Everything below a card's header. Height tweens between 0 and auto (--dur-base open, --dur-quick close; interruptible), content fades and rises 4px.
 * Stays mounted while closed (inert) so scroll positions and drafts survive; overflow is clipped only while
 * closed or moving, so popovers inside an open card aren't cut off.
 */
export function CardBody({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  const reduce = useReduceMotion();
  const [moving, setMoving] = useState(false);
  const delay = staggerFor(id);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const live = useRef({ open, moving, reduce });
  live.current = { open, moving, reduce };

  // Content-driven height changes (a picked day, a task added, late data) glide instead of jumping: the new height is
  // laid out once, then the body animates from the old height to it. The grid's span observer follows every frame,
  // so neighbouring cards glide with it. Interruptible: a change mid-glide starts from the current height.
  // The check runs in a layout effect after every render, before the browser lays out and paints: the grid's own
  // ResizeObserver is notified first, and if it saw the unpinned height its rows would jump for one painted frame.
  // The ResizeObserver below catches changes that don't re-render this card.
  const check = useRef<() => void>(() => {});
  useLayoutEffect(() => check.current());
  useLayoutEffect(() => {
    const o = outer.current, i = inner.current;
    if (!o || !i) return;
    let last = i.offsetHeight;
    check.current = () => {
      const h = i.offsetHeight;
      const prev = last;
      last = h;
      const { open: isOpen, moving: toggling, reduce: r } = live.current;
      if (!isOpen || toggling || r || Math.abs(h - prev) < 2) return;
      const running = o.getAnimations().find((a) => a.id === "body-glide");
      const from = running ? o.getBoundingClientRect().height : prev;
      running?.cancel();
      o.style.overflow = "hidden";
      // While gliding the body's size is pinned, so the content must keep its own height (no flex grow / shrink).
      i.style.flex = "none";
      const a = o.animate([{ height: `${from}px` }, { height: `${h}px` }], { duration: dur.base * 1000, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
      a.id = "body-glide";
      a.onfinish = a.oncancel = () => {
        if (o.getAnimations().some((x) => x.id === "body-glide" && x !== a)) return;
        i.style.flex = "";
        o.style.overflow = live.current.open && !live.current.moving ? "visible" : "hidden";
      };
    };
    const ro = new ResizeObserver(() => check.current());
    ro.observe(i);
    return () => { ro.disconnect(); check.current = () => {}; };
  }, []);

  return (
    <motion.div
      ref={outer}
      className={s.cardBody}
      initial={false}
      // The body fades with its height (it never appears at full opacity); the content also rises 4px.
      animate={{ height: open ? "auto" : 0, opacity: open ? 1 : 0 }}
      transition={reduce
        ? { height: { duration: 0 }, opacity: { duration: dur.quick, ease: ease.out } }
        : { duration: open ? dur.base : dur.quick, ease: ease.out, delay }}
      onAnimationStart={() => setMoving(true)}
      onAnimationComplete={() => setMoving(false)}
      // Contain only while moving: the height tween then relayouts just this card, not the page around it.
      style={{ overflow: open && !moving ? "visible" : "hidden", contain: moving ? "layout paint" : undefined }}
      inert={!open}
      aria-hidden={!open || undefined}
    >
      <motion.div
        ref={inner}
        className={s.cardBodyInner}
        initial={false}
        animate={open ? { y: 0 } : { y: reduce ? 0 : 4 }}
        transition={{ duration: open ? dur.base : dur.quick, ease: ease.out, delay }}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

/**
 * Click anywhere on a collapsed card opens it; on an open card, clicking its header row (not a link/button
 * inside it) closes it. Attach as the card section's onClick.
 */
export function cardClick(e: MouseEvent<HTMLElement>, [isOpen, toggle]: [boolean, () => void]) {
  const target = e.target as HTMLElement;
  if (target.closest("[data-card-grip]")) return;
  if (!isOpen) { e.preventDefault(); toggle(); return; }
  if (target.closest("a, button, input, textarea, select, [role=button], [contenteditable]")) return;
  if (target.closest("[data-card-head]")) toggle();
}

/* ---- which cards are shown ---- */
export function useHiddenCards(): Set<string> {
  const ids = hiddenStore.useValue();
  return useMemo(() => new Set(ids), [ids]);
}
function toggleHidden(id: string) {
  const cur = hiddenStore.get();
  hiddenStore.set(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
}

const COUNTS: { v: ColumnCount; label: string }[] = [{ v: 2, label: "2" }, { v: 3, label: "3" }];

/** Layout menu row. `lead` sits on the left of the same row (the picked day's summary), so it never moves the cards. */
export function TodayToolbar({ lead }: { lead?: ReactNode }) {
  const { layout } = useLayout();
  const count = layout?.count ?? DEFAULT_COUNT;
  const hiddenNow = useHiddenCards();
  const openIds = openStore.useValue();
  const reduce = useReduceMotion();
  const shown = CARDS.filter((c) => !hiddenNow.has(c.id)).map((c) => c.id as string);
  const allOpen = shown.length > 0 && shown.every((id) => openIds.includes(id));
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    // preventDefault so TodayPage's Esc (back to today) leaves the picked day alone.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setMenu(false); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  const shift = reduce ? 0 : -4;
  return (
    <div className={s.toolbar}>
      {lead}
      <div className={s.menuWrap} ref={ref}>
        <button type="button" className={cx(s.toolBtn, s.moreBtn)} aria-label="Layout" title="Layout" aria-expanded={menu} aria-haspopup="menu" onClick={() => setMenu(!menu)}>
          <MoreHorizontal size={15} />
        </button>
        <AnimatePresence>
          {menu && (
            <motion.div
              className={s.cardMenu}
              role="menu"
              initial={{ opacity: 0, y: shift }}
              animate={{ opacity: 1, y: 0, transition: reduce ? { duration: dur.quick } : { ...spring.snappy, opacity: { duration: dur.quick, ease: ease.out } } }}
              exit={{ opacity: 0, y: shift, transition: { duration: dur.quick, ease: ease.out } }}
            >
              {/* Set-once layout preferences live here, not as permanent chrome above the content. */}
              <div className={s.seg} role="radiogroup" aria-label="Columns">
                <span className={s.segLabel} aria-hidden>Columns</span>
                {COUNTS.map((c) => (
                  <button key={c.v} type="button" role="radio" aria-checked={count === c.v} className={s.segBtn}
                    title={`${c.v} columns`}
                    onClick={() => count !== c.v && setColumnCount(c.v)}>
                    {count === c.v && (
                      <motion.span layoutId="todayColSeg" className={s.segPill} aria-hidden
                        transition={reduce ? { duration: 0 } : spring.snappy} />
                    )}
                    <span className={s.segText}>{c.label}</span>
                  </button>
                ))}
              </div>
              <button type="button" className={s.toolBtn} onClick={() => setAllOpen(!allOpen, shown)}>
                {allOpen ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />} {allOpen ? "Collapse all" : "Expand all"}
              </button>
              <div className={s.cardMenuSep} />
              <div className={s.cardMenuTitle}>Show on Today</div>
              {CARDS.map((c) => (
                <label key={c.id} className={s.cardMenuItem}>
                  <input type="checkbox" checked={!hiddenNow.has(c.id)} onChange={() => toggleHidden(c.id)} />
                  {c.label}
                </label>
              ))}
              <div className={s.cardMenuSep} />
              <button type="button" role="menuitem" className={s.cardMenuItem} onClick={() => { resetLayout(); setMenu(false); }}>
                <RotateCcw size={13} aria-hidden /> Reset layout
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
