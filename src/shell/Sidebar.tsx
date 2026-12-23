import {
  AlarmClock, CalendarDays, CheckSquare, Eye, EyeOff, GripVertical, Lock, NotebookPen, PanelLeftClose, PanelLeftOpen,
  Settings, Sun, Timer,
} from "lucide-react";
import { motion, Reorder } from "motion/react";
import { dur, ease, fade, spring, useReduceMotion } from "../lib/motion";
import { setSidebarOpen, useSidebarCompact, useSidebarMode, useSidebarModeLoaded, useSidebarOpen } from "./sidebarMode";
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type ComponentType, type ReactElement, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode,
} from "react";
import { useExitFade } from "../app/contextMenu";
import { useNav, type Route } from "../app/nav";
import { useShortcut } from "../app/shortcuts";
import { WarmTooltip, WarmTooltipGroup } from "../components/reactbits";
import { cx } from "../components/ui";
import { useFocus } from "../features/focus/FocusContext";
import { getSetting, setSetting } from "../lib/settings";
import { captureLefts, cancelGlides, glideFromLefts, type FlipSnapshot } from "../lib/flip";
import { announceLayoutGlide } from "../components/caret";
import s from "./Sidebar.module.css";

type Icon = ComponentType<{ size?: number }>;
interface Item { route: Route; label: string; Icon: Icon }

/** Default order. Routes missing from a saved order are appended in this order, so new screens still appear. */
const ITEMS: Item[] = [
  { route: "today", label: "Today", Icon: Sun },
  { route: "todos", label: "Todos", Icon: CheckSquare },
  { route: "calendar", label: "Calendar", Icon: CalendarDays },
  { route: "notes", label: "Notes", Icon: NotebookPen },
  { route: "focus", label: "Focus", Icon: Timer },
  { route: "alarms", label: "Alarms", Icon: AlarmClock },
];
const BY_ROUTE = new Map(ITEMS.map((i) => [i.route, i]));
const DEFAULT_ORDER = ITEMS.map((i) => i.route);

const K_ORDER = "sidebar.order";
const K_HIDDEN = "sidebar.hidden";
/** Layout widths (px); must match .sidebar / .collapsed in Sidebar.module.css. */
const FULL_W = 232;
const RAIL_W = 60;

/**
 * Open <-> collapsed is a translateX slide of the fixed-position sidebar (drawer curve; the exit is faster).
 * The main area's width changes once: at the start of a grow, at the end of a shrink, so it never reflows per frame.
 */
const SLIDE_IN = { duration: dur.panel, ease: ease.drawer } as const;
const SLIDE_OUT = { duration: dur.base, ease: ease.drawer } as const;
/** How long the slot keeps its old width while the sidebar shrinks (slide out / full -> rail width transition). */
const SHRINK_MS = { collapse: dur.base * 1000, rail: dur.panel * 1000 };

/** Auto-hide timings (ms): intent delay before the edge hot-zone opens the peek, grace before it slides away. */
const OPEN_DELAY = 80;
const CLOSE_DELAY = 300;
/** Pointer distance from the left edge (px) at which the edge handle brightens. */
const APPROACH_PX = 48;
const PEEK_SPRING = { type: "spring", visualDuration: 0.22, bounce: 0 } as const;


const normalizeOrder = (saved: unknown): Route[] => {
  const known = Array.isArray(saved) ? saved.filter((r): r is Route => BY_ROUTE.has(r as Route)) : [];
  const unique = Array.from(new Set(known));
  return [...unique, ...DEFAULT_ORDER.filter((r) => !unique.includes(r))];
};
const normalizeHidden = (saved: unknown): Route[] =>
  Array.isArray(saved) ? Array.from(new Set(saved.filter((r): r is Route => BY_ROUTE.has(r as Route)))) : [];

const persist = (key: string, value: unknown) => { setSetting(key, value).catch((e) => console.error(e)); };

const fmt = (ms: number) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

/** Tooltip only in the collapsed rail; the expanded sidebar shows labels already. */
function Tip({ on, content, shortcut, children }: { on: boolean; content: ReactNode; shortcut?: string; children: ReactElement }) {
  return (
    <WarmTooltip content={content} shortcut={shortcut} side="right" disabled={!on} className={s.tip}>
      {children}
    </WarmTooltip>
  );
}

/** The filled active-item background; glides between items (shared layoutId). */
/**
 * `layoutDependency` limits layout measurement to route changes. Without it the pill (a layout node) also animated on
 * every unrelated layout change — reorder drags, collapse/expand, hiding an item — and could be left mid-flight
 * between two items as a stray bar.
 */
const ActivePill = ({ route }: { route: Route }) => (
  <motion.span layoutId="sidebar-active" layoutDependency={route} className={s.pill} transition={spring.snappy} aria-hidden />
);

/** Ctrl+1…9 opens the nth visible sidebar page (follows the user's order). */
function NavKey({ route, index, go }: { route: Route; index: number; go: (r: Route) => void }) {
  useShortcut({
    id: `nav.${route}`, keys: `Mod+${index + 1}`, label: `Go to ${BY_ROUTE.get(route)!.label}`, group: "Navigation", scope: "global",
    allowInInputs: true, run: () => go(route),
  });
  return null;
}

export function Sidebar() {
  const focus = useFocus();
  const nav = useNav();
  const inSession = focus.status !== "idle";

  const [order, setOrder] = useState<Route[]>(DEFAULT_ORDER);
  const [hidden, setHidden] = useState<Route[]>([]);
  const mode = useSidebarMode();
  const open = useSidebarOpen();
  const compact = useSidebarCompact();
  const modeLoaded = useSidebarModeLoaded();
  const autoHide = !open;
  const reduce = useReduceMotion();
  const targetW = !open ? 0 : compact ? RAIL_W : FULL_W;
  /** Width the main area gives up. Grows at once; shrinks only after the sidebar has finished moving. */
  const [slotW, setSlotW] = useState(targetW);
  /** Rail look of the sidebar. Lags a collapse so the sidebar slides out as it looked, then becomes the full peek. */
  const [collapsed, setCollapsed] = useState(open && compact);
  /** Whether the next x animation is an open/collapse toggle (drawer tween) or a hover peek (spring). */
  const via = useRef<"toggle" | "peek">("peek");
  const [peek, setPeek] = useState(false);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false); // no width animation until saved state has loaded
  const [showHidden, setShowHidden] = useState(false);
  const [menu, setMenu] = useState<{ route: Route; x: number; y: number } | null>(null);
  const menuFade = useExitFade<HTMLDivElement>(); // the menu fades out on close instead of vanishing
  const orderRef = useRef(order);
  orderRef.current = order;
  const dragging = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getSetting<unknown>(K_ORDER, null), getSetting<unknown>(K_HIDDEN, [])])
      .then(([o, h]) => {
        if (cancelled) return;
        setOrder(normalizeOrder(o));
        setHidden(normalizeHidden(h));
      })
      .catch((e) => console.error(e))
      .finally(() => { if (!cancelled && modeLoaded) requestAnimationFrame(() => setReady(true)); });
    return () => { cancelled = true; };
  }, [modeLoaded]);

  // The main area takes its new width at once (one reflow), then glides from where it was to where it now is with
  // the sidebar's own curve and duration (FLIP, transform only), so sidebar and page move as one piece, no snap.
  const slotEl = useRef<HTMLDivElement>(null);
  const slotRef = useRef(slotW);
  slotRef.current = slotW;
  const pendingGlide = useRef<{ main: HTMLElement; before: FlipSnapshot; timing: KeyframeAnimationOptions } | null>(null);
  const mainGlides = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    if (open) setCollapsed(compact);
    const from = slotRef.current;
    setSlotW(targetW);
    const main = slotEl.current?.parentElement?.querySelector<HTMLElement>(":scope > main") ?? null;
    const delta = from - targetW;
    if (main && delta !== 0 && ready && !reduce) {
      const t = !open ? SLIDE_OUT : SLIDE_IN;
      const timing = { duration: t.duration * 1000, easing: `cubic-bezier(${t.ease.join(",")})` };
      // The page glides once the new width is laid out (effect below): each block from its own old spot, so
      // centred content (a note, a narrow page) moves half as far as left-anchored content instead of jumping.
      cancelGlides(mainGlides.current);
      pendingGlide.current = { main, before: captureLefts(main), timing };
      // Open <-> collapsed: run the sidebar's own slide on the compositor too (it overrides motion's JS-driven x while
      // it plays), so a heavy reflow frame can't hold the sidebar back while the page keeps gliding: lockstep.
      const aside = asideRef.current;
      if (aside && (from === 0 || targetW === 0)) {
        aside.getAnimations().forEach((a) => a.cancel());
        aside.animate(open ? [{ transform: "translateX(-100%)" }, { transform: "translateX(0)" }]
          : [{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }], timing);
      }
    }
    if (open) return;
    if (!ready || reduce) { setCollapsed(false); return; }
    // Keep the rail look while it slides out, then switch to the full-width peek layout.
    const tm = window.setTimeout(() => setCollapsed(false), SHRINK_MS.collapse);
    return () => window.clearTimeout(tm);
  }, [targetW, open, compact, ready, reduce]);

  useLayoutEffect(() => {
    const p = pendingGlide.current;
    if (!p) return;
    pendingGlide.current = null;
    mainGlides.current = glideFromLefts(p.main, p.before, p.timing);
    announceLayoutGlide(Number(p.timing.duration) || 0); // caret, slash menu and selection bubble follow the text
  }, [slotW]);

  // Other layouts (e.g. centred toasts) read --sidebar-w; keep it truthful (the collapsed overlay takes no width).
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--sidebar-w", `${slotW}px`);
  }, [slotW]);
  useEffect(() => () => { document.documentElement.style.removeProperty("--sidebar-w"); }, []);

  // ---- auto-hide peek ----
  const asideRef = useRef<HTMLElement>(null);
  const hovered = useRef(false);
  const kbFocus = useRef(false);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const holdRef = useRef({ menu: !!menu });
  holdRef.current = { menu: !!menu };

  const clearTimers = () => { window.clearTimeout(openTimer.current); window.clearTimeout(closeTimer.current); };
  /** Hide now, dropping keyboard focus out of the overlay so it can't keep it open. */
  const hidePeek = useCallback(() => {
    clearTimers();
    setPeek(false);
    setMenu(null);
    const a = document.activeElement;
    if (a instanceof HTMLElement && asideRef.current?.contains(a)) a.blur();
    kbFocus.current = false;
  }, []);
  /** Slide out after the grace delay unless something still holds it open. */
  const scheduleClose = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      const h = holdRef.current;
      if (h.menu || hovered.current || kbFocus.current || dragging.current) return;
      setPeek(false);
    }, CLOSE_DELAY);
  }, []);
  useEffect(() => () => clearTimers(), []);

  // Leaving auto-hide resets the peek.
  useEffect(() => {
    if (!autoHide) { clearTimers(); setPeek(false); setNear(false); }
  }, [autoHide]);

  // A context menu closing re-evaluates whether the peek should stay.
  useEffect(() => {
    if (autoHide && peek && !menu) scheduleClose();
  }, [autoHide, peek, menu, scheduleClose]);

  // Edge handle brightens as the pointer approaches the left edge.
  useEffect(() => {
    if (!autoHide) return;
    let last = false;
    const onMove = (e: PointerEvent) => {
      const n = e.clientX <= APPROACH_PX;
      if (n !== last) { last = n; setNear(n); }
    };
    const onLeave = () => { if (last) { last = false; setNear(false); } };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [autoHide]);

  const onZoneEnter = () => {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => { via.current = "peek"; setPeek(true); }, OPEN_DELAY);
  };
  const onZoneLeave = () => { window.clearTimeout(openTimer.current); };

  /** Open <-> collapsed (button and Ctrl+\). Collapsing from a peek or expanding mid-slide both start from where it is. */
  const toggleOpen = useCallback(() => {
    setMenu(null);
    via.current = "toggle";
    if (open) hidePeek();
    else { clearTimers(); setPeek(false); }
    setSidebarOpen(!open);
  }, [open, hidePeek]);

  useShortcut({
    id: "sidebar.toggle", keys: "Mod+\\", label: "Collapse or expand the sidebar", group: "Sidebar", scope: "global", allowInInputs: true,
    run: toggleOpen,
  });
  useShortcut({
    id: "sidebar.close", keys: "Escape", label: "Close the sidebar peek", group: "Sidebar", scope: "global", allowInInputs: true, hidden: true,
    when: () => autoHide && peek && !menu,
    run: () => { hidePeek(); return false; },
  });
  // Page shortcuts are tried before global ones, so a page's own Escape (closing a task panel or a draft
  // behind the peek) would win. While the peek is open, its Escape comes first and goes no further.
  useEffect(() => {
    if (!autoHide || !peek || menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault(); e.stopPropagation();
      hidePeek();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [autoHide, peek, menu, hidePeek]);

  /** Navigate; in auto-hide the peek then slides away. */
  const go = (route: Route) => {
    nav.go(route);
    if (autoHide) hidePeek();
  };

  const visible = order.filter((r) => !hidden.includes(r));

  /** Write a new visible order back into the full order, keeping hidden routes in their slots. */
  const applyVisible = (next: Route[]) => {
    let i = 0;
    setOrder((prev) => prev.map((r) => (hidden.includes(r) ? r : next[i++] ?? r)));
  };

  const move = (route: Route, delta: number) => {
    const from = visible.indexOf(route);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= visible.length) return;
    const next = [...visible];
    next.splice(from, 1);
    next.splice(to, 0, route);
    let i = 0;
    const full = order.map((r) => (hidden.includes(r) ? r : next[i++] ?? r));
    setOrder(full);
    persist(K_ORDER, full);
  };

  const hide = (route: Route) => {
    const next = Array.from(new Set([...hidden, route]));
    setHidden(next);
    persist(K_HIDDEN, next);
    setMenu(null);
  };
  const unhide = (route: Route | "all") => {
    const next = route === "all" ? [] : hidden.filter((r) => r !== route);
    setHidden(next);
    persist(K_HIDDEN, next);
    if (next.length === 0) setShowHidden(false);
  };

  // Close the context menu on outside pointer / Escape / blur.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    // Capture + stop: this Escape is the menu's alone, not also the open page's (e.g. closing a task panel).
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const openMenu = (route: Route, e: ReactMouseEvent) => {
    e.preventDefault();
    let { clientX: x, clientY: y } = e;
    if (x === 0 && y === 0) { // keyboard context-menu key: anchor to the item
      const r = e.currentTarget.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.bottom;
    }
    setMenu({ route, x: Math.min(x, window.innerWidth - 180), y: Math.min(y, window.innerHeight - 48) });
  };

  const lockLabel = inSession ? `Focus session: ${fmt(focus.remainingMs)} left` : "Lock in";

  return (
    <WarmTooltipGroup>
      {/* Layout slot: the sidebar itself is fixed-position, so its motion never re-lays out the main area. */}
      <div ref={slotEl} className={s.slot} style={{ width: slotW }} aria-hidden />
      {visible.slice(0, 9).map((r, i) => <NavKey key={r} route={r} index={i} go={go} />)}
      {autoHide && (
        <div className={cx(s.edgeZone, (near || peek) && s.edgeNear, peek && s.edgeOpen)}
          onPointerEnter={onZoneEnter} onPointerLeave={onZoneLeave} aria-hidden>
          <span className={s.edgeHandle} />
        </div>
      )}
      <motion.aside
        ref={asideRef}
        className={cx(s.sidebar, collapsed && s.collapsed, ready && s.ready, autoHide && s.overlay,
          autoHide && peek && s.overlayOpen)}
        data-collapsed={collapsed ? "" : undefined}
        data-mode={mode}
        initial={false}
        animate={reduce ? { x: 0, opacity: !autoHide || peek ? 1 : 0 }
          : { x: !autoHide || peek ? 0 : "-100%", opacity: 1 }}
        transition={!ready ? { duration: 0 } : reduce ? fade
          : via.current === "toggle" ? (open ? SLIDE_IN : SLIDE_OUT) : PEEK_SPRING}
        aria-hidden={autoHide && !peek ? true : undefined}
        onPointerEnter={() => {
          hovered.current = true;
          if (autoHide) { window.clearTimeout(closeTimer.current); window.clearTimeout(openTimer.current); }
        }}
        onPointerLeave={() => { hovered.current = false; if (autoHide && peek) scheduleClose(); }}
        onFocus={(e) => {
          if (!autoHide) return;
          // Only keyboard focus reveals/holds the peek; a mouse click's focus shouldn't keep it open.
          if ((e.target as HTMLElement).matches(":focus-visible")) {
            kbFocus.current = true;
            window.clearTimeout(closeTimer.current);
            via.current = "peek";
            setPeek(true);
          }
        }}
        onBlur={(e) => {
          if (!autoHide) return;
          if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
          kbFocus.current = false;
          if (peek) scheduleClose();
        }}
      >
        <div className={s.brandRow}>
          <div className={s.brand}>{collapsed ? "n" : "noir"}</div>
          <Tip on content={open ? "Collapse sidebar" : "Expand sidebar"} shortcut="Ctrl+\">
            <button type="button" className={s.collapseBtn} onClick={toggleOpen}
              aria-label={open ? "Collapse sidebar" : "Expand sidebar"}
              aria-expanded={open}
              aria-keyshortcuts="Control+\">
              {open ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>
          </Tip>
        </div>

        <motion.nav layoutScroll className={s.nav} aria-label="Main">
          <Reorder.Group as="ul" axis="y" values={visible} onReorder={applyVisible} className={s.list} ref={listRef}>
            {visible.map((route, index) => {
              const { label, Icon } = BY_ROUTE.get(route)!;
              const active = nav.route === route;
              return (
                <Reorder.Item
                  key={route}
                  value={route}
                  as="li"
                  className={s.li}
                  onDragStart={() => { dragging.current = true; setMenu(null); }}
                  onDragEnd={() => {
                    persist(K_ORDER, orderRef.current);
                    setTimeout(() => {
                      dragging.current = false;
                      if (autoHide && !hovered.current) scheduleClose();
                    }, 0);
                  }}
                  // Keep the dragged row inside the list: dragging past the ends used to overflow .nav and flash a scrollbar.
                  dragConstraints={listRef}
                  dragElastic={0.08}
                  whileDrag={{ zIndex: 2, boxShadow: "0 6px 16px -8px rgb(0 0 0 / 0.35)" }}
                >
                  <Tip on={collapsed} content={label} shortcut={index < 9 ? `Ctrl+${index + 1}` : undefined}>
                    <button
                      type="button"
                      className={cx(s.item, active && s.active)}
                      aria-current={active ? "page" : undefined}
                      aria-label={collapsed ? label : undefined}
                      aria-keyshortcuts={`${index < 9 ? `Control+${index + 1} ` : ""}Alt+ArrowUp Alt+ArrowDown`}
                      onClick={() => { if (!dragging.current) go(route); }}
                      onContextMenu={(e) => openMenu(route, e)}
                      onKeyDown={(e: ReactKeyboardEvent) => {
                        if (!e.altKey) return;
                        if (e.key === "ArrowUp") { e.preventDefault(); move(route, -1); }
                        else if (e.key === "ArrowDown") { e.preventDefault(); move(route, 1); }
                      }}
                    >
                      {active && <ActivePill route={nav.route} />}
                      <Icon size={16} />
                      <span className={s.label}>{label}</span>
                      <span className={s.grip} aria-hidden><GripVertical size={14} /></span>
                    </button>
                  </Tip>
                </Reorder.Item>
              );
            })}
          </Reorder.Group>

          {hidden.length > 0 && (
            <div className={s.hiddenBox}>
              <Tip on={collapsed} content={`${showHidden ? "Collapse" : "Show"} hidden (${hidden.length})`}>
                <button type="button" className={s.showHidden} aria-expanded={showHidden}
                  aria-label={collapsed ? `Show hidden (${hidden.length})` : undefined}
                  onClick={() => setShowHidden((v) => !v)}>
                  <EyeOff size={14} />
                  <span className={s.label}>Show hidden ({hidden.length})</span>
                  {collapsed && <span className={s.badge}>{hidden.length}</span>}
                </button>
              </Tip>
              {showHidden && (
                <ul className={s.list}>
                  {order.filter((r) => hidden.includes(r)).map((route) => {
                    const { label, Icon } = BY_ROUTE.get(route)!;
                    return (
                      <li key={route} className={s.li}>
                        <Tip on={collapsed} content={`Show ${label}`}>
                          <button type="button" className={cx(s.item, s.hiddenItem)} onClick={() => unhide(route)}
                            aria-label={`Show ${label}`}>
                            <Icon size={16} />
                            <span className={s.label}>{label}</span>
                            <span className={s.restore} aria-hidden><Eye size={14} /></span>
                          </button>
                        </Tip>
                      </li>
                    );
                  })}
                  {hidden.length > 1 && !collapsed && (
                    <li className={s.li}>
                      <button type="button" className={s.showAll} onClick={() => unhide("all")}>Show all</button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
        </motion.nav>

        <div className={s.spacer} />
        <div className={s.divider} />
        <Tip on={collapsed} content="Settings" shortcut="Ctrl+,">
          <button type="button" className={cx(s.item, nav.route === "settings" && s.active)}
            aria-current={nav.route === "settings" ? "page" : undefined} aria-label={collapsed ? "Settings" : undefined}
            onClick={() => go("settings")}>
            {nav.route === "settings" && <ActivePill route={nav.route} />}
            <Settings size={16} />
            <span className={s.label}>Settings</span>
          </button>
        </Tip>
        <Tip on={collapsed} content={lockLabel}>
          <button type="button" className={cx(s.lockIn, inSession && s.lockInSession)} aria-label={collapsed ? lockLabel : undefined}
            onClick={() => { if (inSession) go("focus"); else { focus.lockIn(); if (autoHide) hidePeek(); } }}>
            {inSession
              ? <>{!collapsed && <Timer size={16} />}<span className={s.timer}>{fmt(focus.remainingMs)}</span></>
              : collapsed ? <Lock size={16} /> : "Lock in"}
          </button>
        </Tip>
      </motion.aside>

      {menu && (
        <div ref={menuFade} className={s.menu} role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" role="menuitem" className={s.menuItem} autoFocus onClick={() => hide(menu.route)}>
            <EyeOff size={14} /> Hide {BY_ROUTE.get(menu.route)!.label}
          </button>
        </div>
      )}
    </WarmTooltipGroup>
  );
}
