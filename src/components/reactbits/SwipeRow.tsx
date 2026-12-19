/**
 * React Bits "Swipe Row", translated to Noir's monochrome tokens.
 * A horizontal drag reveals an action drawer with rubber-band resistance past its
 * edge and a velocity-projected snap. Dragging past `commitAt` of the row's width
 * spreads the primary action across the row ("Release to complete"); releasing there
 * collapses the row and commits. Fully keyboard operable via a visually hidden toggle:
 * ArrowLeft opens, ArrowRight / Escape closes, Enter / Space toggles.
 *
 * Noir: the primary action is Complete (inverse fill), secondary actions sit on --surface.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import { Check } from "lucide-react";
import styles from "./SwipeRow.module.css";

export interface SwipeAction {
  id: string;
  label: string;
  icon?: ReactNode;
  /** "primary" = the full-width action revealed first / committed by a full swipe. */
  onSelect?: () => void;
}

export interface SwipeRowProps {
  children: ReactNode;
  /** First action is the primary one (full swipe commits it). */
  actions: SwipeAction[];
  /** Full swipe past `commitAt` → collapses the row and calls this (Noir: complete the task). */
  onCommit?: () => void;
  /** Label shown while past the commit point, e.g. "Release to complete". */
  commitLabel?: string;
  fullSwipe?: boolean;   // default true
  height?: number;       // default 52
  disabled?: boolean;
  label?: string;        // aria-label
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Fraction of the row width past which a release commits. Default 0.6. */
  commitAt?: number;
  /** Width of each action button in px. Default 80. */
  actionWidth?: number;
  /** Corner radius in px. Default 10. */
  radius?: number;
  /** Which way the surface slides to reveal actions. Default "left". */
  direction?: "left" | "right";
  /** Rubber-band resistance, 0.05–1. Default 0.55. */
  resistance?: number;
  /** Row collapse duration after a commit, ms. Default 200. */
  collapseMs?: number;
  /** Close the drawer after a secondary action. Default true. */
  closeOnAction?: boolean;
}

const HYST = 10;
const FLICK = 110;
const DECEL = 0.998;
const VMAX = 1500;
const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const SPRING_UI = { type: "spring", duration: 0.3, bounce: 0 } as const;
const SNAP_BOUNCE = 0.2;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const rubber = (o: number, dim: number, c: number) => (o * dim * c) / (dim + c * Math.abs(o));
const unrubber = (y: number, dim: number, c: number) => (y * dim) / (c * Math.max(1, dim - Math.abs(y)));
const project = (v: number) => ((v / 1000) * DECEL) / (1 - DECEL);
const velocityOf = (hist: [number, number][]) => {
  if (hist.length < 2) return 0;
  const a = hist[0];
  const b = hist[hist.length - 1];
  return ((b[1] - a[1]) / Math.max(1, b[0] - a[0])) * 1000;
};

interface Grip { id: number; x0: number; y0: number; grab: number | null; moved: boolean; hist: [number, number][] }
type Phase = "idle" | "committing" | "collapsing";

export function SwipeRow({
  children,
  actions,
  onCommit,
  commitLabel = "Release to complete",
  fullSwipe = true,
  height = 52,
  disabled = false,
  label = "List item",
  className,
  open: openProp,
  onOpenChange,
  commitAt = 0.6,
  actionWidth = 80,
  radius = 10,
  direction = "left",
  resistance = 0.55,
  collapseMs = 200,
  closeOnAction = true,
}: SwipeRowProps) {
  const uid = useId();
  const reduce = useReduceMotion();
  const s = direction === "left" ? -1 : 1;
  const A = actionWidth;
  const n = actions.length;
  const D = n * A;
  const c = clamp(resistance, 0.05, 1);
  const primary = actions[0];
  const [openState, setOpenState] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [armed, setArmed] = useState(false);
  const [say, setSay] = useState("");
  const open = openProp ?? openState;

  const root = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const w = useRef(360);
  const grip = useRef<Grip | null>(null);
  const unwatch = useRef<(() => void) | null>(null);
  const live = useRef<{ move: (e: PointerEvent) => void; up: (e: PointerEvent) => void }>({ move: () => {}, up: () => {} });
  const foldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const heading = useRef<number | null>(null);
  const suppressClick = useRef(false);

  const x = useMotionValue(0);
  const spread = useMotionValue(0);
  const spreading = useRef(false);
  const landed = useMotionValue(0);
  const commitPoint = () => Math.max(commitAt * w.current, D + A / 2);
  const canCommit = () => fullSwipe && n > 0 && commitPoint() <= w.current;
  const exposed = useTransform(x, (v) => s * v);
  const surfaceXf = useTransform(x, (v) => `translateX(${v}px)`);
  const railXf = useTransform(exposed, (e) => `translateX(${-s * Math.max(0, D - e)}px)`);
  const shift = useTransform([exposed, spread], ([e, p]: number[]) => p * Math.max(0, e - A));
  const blockXf = useTransform(shift, (v) => `translateX(${s * v}px)`);
  const glyphXf = useTransform([shift, landed], ([v, l]: number[]) => `translateX(${-s * l * (v - (w.current - A) / 2)}px)`);

  const map = (raw: number) => {
    const W = w.current;
    if (raw < 0) return rubber(raw, W, c);
    if (raw <= D) return raw;
    if (!canCommit()) return D + rubber(raw - D, W, c);
    const C = commitPoint();
    const knee = D + (C - D) / c;
    return raw <= knee ? D + c * (raw - D) : C + rubber(raw - knee, W, c);
  };
  const inv = (ex: number) => {
    const W = w.current;
    if (ex < 0) return unrubber(ex, W, c);
    if (ex <= D) return ex;
    if (!canCommit()) return D + unrubber(ex - D, W, c);
    const C = commitPoint();
    const knee = D + (C - D) / c;
    return ex <= C ? D + (ex - D) / c : knee + unrubber(ex - C, W, c);
  };

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    w.current = el.offsetWidth || w.current;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) w.current = width;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => {
    clearTimeout(foldTimer.current);
    unwatch.current?.();
  }, []);

  const setOpen = (next: boolean) => {
    if (next === open) return;
    setOpenState(next);
    onOpenChange?.(next);
  };
  const settle = (target: number, v = 0) => {
    heading.current = s * target;
    if (reduce) {
      animate(x, s * target, { duration: 0.2, ease: EASE_OUT });
      return;
    }
    const flick = Math.abs(v) >= FLICK;
    animate(
      x,
      s * target,
      flick
        ? { type: "spring", duration: 0.4, bounce: SNAP_BOUNCE, velocity: s * clamp(v, -VMAX, VMAX) }
        : { ...SPRING_UI, velocity: s * v },
    );
  };
  const setSpread = (on: boolean) => {
    if (spreading.current === on) return;
    spreading.current = on;
    setArmed(on);
    if (!on) setSay("");
    if (reduce) spread.set(on ? 1 : 0);
    else animate(spread, on ? 1 : 0, SPRING_UI);
    if (on && primary) setSay(commitLabel);
  };
  const runCommit = (a: SwipeAction) => {
    if (a === primary && onCommit) onCommit();
    else a.onSelect?.();
  };
  const commit = (a: SwipeAction, viaKey: boolean, v = 0) => {
    const leap = a === primary;
    setPhase("committing");
    setSay(a.label);
    setOpen(false);
    const fold = () => {
      setPhase("collapsing");
      foldTimer.current = setTimeout(() => runCommit(a), reduce ? 0 : collapseMs);
    };
    if (viaKey || reduce) {
      if (leap) {
        spread.set(1);
        landed.set(1);
      }
      if (viaKey) {
        x.set(s * w.current);
        fold();
      } else animate(x, s * w.current, { duration: 0.2, ease: EASE_OUT }).then(fold);
      return;
    }
    if (leap) {
      if (spread.get() < 1) animate(spread, 1, SPRING_UI);
      animate(landed, 1, SPRING_UI);
    }
    animate(x, s * w.current, { ...SPRING_UI, velocity: s * v }).then(fold);
  };

  // Controlled `open` changes settle the surface.
  useEffect(() => {
    if (grip.current || phase !== "idle") return;
    const target = open ? D : 0;
    if (heading.current === s * target) return;
    if (Math.abs(x.get() - s * target) > 0.5) settle(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, D, s]);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || n === 0 || phase !== "idle" || grip.current || e.button !== 0) return;
    x.stop();
    heading.current = null;
    suppressClick.current = false;
    grip.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, grab: null, moved: false, hist: [] };
    unwatch.current?.();
    const onMove = (ev: PointerEvent) => { if (ev.isTrusted) live.current.move(ev); };
    const onUp = (ev: PointerEvent) => { if (ev.isTrusted) live.current.up(ev); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    unwatch.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  };
  const move = (e: PointerEvent) => {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    if (g.grab === null) {
      const dx = e.clientX - g.x0;
      const dy = e.clientY - g.y0;
      if (Math.abs(dx) < HYST || Math.abs(dx) < Math.abs(dy)) return;
      g.grab = s * (g.x0 + Math.sign(dx) * HYST) - inv(exposed.get());
      g.moved = true;
      root.current?.setAttribute("data-dragging", "");
      // Capture only once a drag is recognised, so plain clicks on children still land.
      try { surface.current?.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    const ex = map(s * e.clientX - g.grab);
    x.set(s * ex);
    g.hist.push([performance.now(), ex]);
    if (g.hist.length > 4) g.hist.shift();
    setSpread(canCommit() && ex >= commitPoint());
  };
  const up = (e: PointerEvent) => {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    grip.current = null;
    unwatch.current?.();
    unwatch.current = null;
    root.current?.removeAttribute("data-dragging");
    try { surface.current?.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (e.type === "pointercancel") {
      setSpread(false);
      settle(open ? D : 0);
      return;
    }
    const ex = exposed.get();
    const v = velocityOf(g.hist);
    if (!g.moved) {
      if (open) {
        setOpen(false);
        settle(0);
      }
      return;
    }
    suppressClick.current = true;
    if (primary && canCommit() && ex >= commitPoint()) {
      commit(primary, false, v);
      return;
    }
    const target = Math.abs(v) >= FLICK ? (v > 0 ? D : 0) : ex + project(v) > D / 2 ? D : 0;
    setSpread(false);
    setOpen(target === D);
    settle(target, v);
  };
  live.current = { move, up };

  const focusToggle = () =>
    surface.current?.querySelector<HTMLButtonElement>("button[aria-controls]")?.focus({ preventScroll: true });

  const act = (a: SwipeAction, e: ReactMouseEvent) => {
    if (phase !== "idle") return;
    if (a === primary) {
      commit(a, e.detail === 0);
      return;
    }
    a.onSelect?.();
    if (!closeOnAction) return;
    setOpen(false);
    if (e.detail === 0) {
      heading.current = 0;
      x.jump(0);
      focusToggle();
    } else settle(0);
  };
  const openNow = () => {
    heading.current = s * D;
    x.jump(s * D);
    requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>(`.${styles.rail} button`)?.focus({ preventScroll: true }));
    setOpen(true);
    setSay(`${n} ${n === 1 ? "action" : "actions"} revealed`);
  };
  const closeNow = () => {
    heading.current = 0;
    x.jump(0);
    setOpen(false);
  };
  const onToggleKey = (e: ReactKeyboardEvent) => {
    if (disabled || phase !== "idle" || n === 0) return;
    const openKey = s < 0 ? "ArrowLeft" : "ArrowRight";
    const closeKey = s < 0 ? "ArrowRight" : "ArrowLeft";
    const toggle = e.key === "Enter" || e.key === " ";
    if (e.key === openKey || (toggle && !open)) {
      e.preventDefault();
      openNow();
    } else if (e.key === closeKey || e.key === "Escape" || (toggle && open)) {
      e.preventDefault();
      closeNow();
    }
  };
  const onToggleClick = (e: ReactMouseEvent) => {
    if (e.detail !== 0 || disabled || phase !== "idle" || n === 0) return;
    if (open) closeNow();
    else openNow();
  };

  const railId = `${uid}-rail`;
  const cssVars = {
    "--sr-h": `${height}px`,
    "--sr-r": `${radius}px`,
    "--sr-a": `${A}px`,
    "--sr-collapse": `${reduce ? 0 : collapseMs}ms`,
  } as CSSProperties;

  return (
    <div
      ref={root}
      role="group"
      aria-label={label}
      className={`${styles.row}${className ? ` ${className}` : ""}`}
      data-direction={direction}
      data-open={open ? "" : undefined}
      data-phase={phase}
      data-armed={armed ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      style={cssVars}
    >
      <div className={styles.clip}>
        <motion.div
          id={railId}
          className={styles.rail}
          style={{ transform: railXf }}
          inert={!open || disabled}
          aria-hidden={!open}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === (s < 0 ? "ArrowRight" : "ArrowLeft")) {
              e.preventDefault();
              e.stopPropagation();
              closeNow();
              focusToggle();
            }
          }}
        >
          {actions.slice(1).map((a, i) => (
            <button
              key={a.id}
              type="button"
              className={styles.action}
              onClick={(e) => act(a, e)}
              style={s < 0 ? { right: (i + 1) * A } : { left: (i + 1) * A }}
            >
              <span className={styles.glyph}>
                {a.icon ? <span className={styles.icon}>{a.icon}</span> : null}
                <span>{a.label}</span>
              </span>
            </button>
          ))}
          {primary ? (
            <motion.div className={styles.block} style={{ transform: blockXf }}>
              <motion.button
                type="button"
                className={`${styles.action} ${styles.commit}`}
                style={{ transform: glyphXf }}
                onClick={(e) => act(primary, e)}
              >
                <span className={styles.glyph}>
                  <span className={styles.icon}>{primary.icon ?? <Check size={18} strokeWidth={2.25} />}</span>
                  <span>{armed ? commitLabel : primary.label}</span>
                </span>
              </motion.button>
            </motion.div>
          ) : null}
        </motion.div>
        <motion.div
          ref={surface}
          className={styles.surface}
          style={{ transform: surfaceXf }}
          onPointerDown={down}
          onClickCapture={(e) => {
            if (!suppressClick.current) return;
            suppressClick.current = false;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {children}
          <button
            type="button"
            className={styles.toggle}
            tabIndex={disabled ? -1 : 0}
            aria-expanded={open}
            aria-controls={railId}
            aria-keyshortcuts={s < 0 ? "ArrowLeft" : "ArrowRight"}
            onKeyDown={onToggleKey}
            onClick={onToggleClick}
          >
            {n} {n === 1 ? "action" : "actions"}
          </button>
        </motion.div>
      </div>
      <span className={styles.sr} aria-live="polite">{say}</span>
    </div>
  );
}
