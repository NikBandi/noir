import {
  AlarmClock, CalendarDays, CheckSquare, Eye, EyeOff, GripVertical, Lock, NotebookPen, PanelLeftClose, PanelLeftOpen,
  Settings, Sun, Timer,
} from "lucide-react";
import { motion, Reorder } from "motion/react";
import { spring } from "../lib/motion";
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type ComponentType, type ReactElement, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode,
} from "react";
import { useNav, type Route } from "../app/nav";
import { WarmTooltip, WarmTooltipGroup } from "../components/reactbits";
import { cx } from "../components/ui";
import { useFocus } from "../features/focus/FocusContext";
import { getSetting, setSetting } from "../lib/settings";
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
const K_COLLAPSED = "sidebar.collapsed";
const RAIL_W = "60px";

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

export function Sidebar() {
  const focus = useFocus();
  const nav = useNav();
  const inSession = focus.status !== "idle";

  const [order, setOrder] = useState<Route[]>(DEFAULT_ORDER);
  const [hidden, setHidden] = useState<Route[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [ready, setReady] = useState(false); // no width animation until saved state has loaded
  const [showHidden, setShowHidden] = useState(false);
  const [menu, setMenu] = useState<{ route: Route; x: number; y: number } | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const dragging = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getSetting<unknown>(K_ORDER, null), getSetting<unknown>(K_HIDDEN, []), getSetting<boolean>(K_COLLAPSED, false)])
      .then(([o, h, c]) => {
        if (cancelled) return;
        setOrder(normalizeOrder(o));
        setHidden(normalizeHidden(h));
        setCollapsed(c === true);
      })
      .catch((e) => console.error(e))
      .finally(() => { if (!cancelled) requestAnimationFrame(() => setReady(true)); });
    return () => { cancelled = true; };
  }, []);

  // Other layouts (e.g. centred toasts) read --sidebar-w; keep it truthful while collapsed.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    if (collapsed) root.setProperty("--sidebar-w", RAIL_W);
    else root.removeProperty("--sidebar-w");
  }, [collapsed]);
  useEffect(() => () => { document.documentElement.style.removeProperty("--sidebar-w"); }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      persist(K_COLLAPSED, !c);
      return !c;
    });
    setMenu(null);
  }, []);

  // Ctrl+\ toggles the rail.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "\\" || e.code === "Backslash")) {
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleCollapsed]);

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
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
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
      <aside className={cx(s.sidebar, collapsed && s.collapsed, ready && s.ready)} data-collapsed={collapsed ? "" : undefined}>
        <div className={s.brandRow}>
          <div className={s.brand}>{collapsed ? "N" : "NOIR"}</div>
          <Tip on content={collapsed ? "Expand sidebar" : "Collapse sidebar"} shortcut="Ctrl+\">
            <button type="button" className={s.collapseBtn} onClick={toggleCollapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} aria-keyshortcuts="Control+\">
              {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>
          </Tip>
        </div>

        <motion.nav layoutScroll className={s.nav} aria-label="Main">
          <Reorder.Group as="ul" axis="y" values={visible} onReorder={applyVisible} className={s.list} ref={listRef}>
            {visible.map((route) => {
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
                    setTimeout(() => { dragging.current = false; }, 0);
                  }}
                  // Keep the dragged row inside the list: dragging past the ends used to overflow .nav and flash a scrollbar.
                  dragConstraints={listRef}
                  dragElastic={0.08}
                  whileDrag={{ zIndex: 2, boxShadow: "0 6px 16px -8px rgb(0 0 0 / 0.35)" }}
                >
                  <Tip on={collapsed} content={label}>
                    <button
                      type="button"
                      className={cx(s.item, active && s.active)}
                      aria-current={active ? "page" : undefined}
                      aria-label={collapsed ? label : undefined}
                      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                      onClick={() => { if (!dragging.current) nav.go(route); }}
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
        <Tip on={collapsed} content="Settings">
          <button type="button" className={cx(s.item, nav.route === "settings" && s.active)}
            aria-current={nav.route === "settings" ? "page" : undefined} aria-label={collapsed ? "Settings" : undefined}
            onClick={() => nav.go("settings")}>
            {nav.route === "settings" && <ActivePill route={nav.route} />}
            <Settings size={16} />
            <span className={s.label}>Settings</span>
          </button>
        </Tip>
        <Tip on={collapsed} content={lockLabel}>
          <button type="button" className={cx(s.lockIn, inSession && s.lockInSession)} aria-label={collapsed ? lockLabel : undefined}
            onClick={() => (inSession ? nav.go("focus") : focus.lockIn())}>
            {inSession
              ? <>{!collapsed && <Timer size={16} />}<span className={s.timer}>{fmt(focus.remainingMs)}</span></>
              : collapsed ? <Lock size={16} /> : "Lock in"}
          </button>
        </Tip>
      </aside>

      {menu && (
        <div className={s.menu} role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" role="menuitem" className={s.menuItem} autoFocus onClick={() => hide(menu.route)}>
            <EyeOff size={14} /> Hide {BY_ROUTE.get(menu.route)!.label}
          </button>
        </div>
      )}
    </WarmTooltipGroup>
  );
}
