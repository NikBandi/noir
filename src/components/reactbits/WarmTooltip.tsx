/**
 * React Bits "Warm Tooltip", translated to Noir's monochrome tokens (inverse surface).
 * Inside a WarmTooltipGroup the first tooltip waits `delay`; while the group is "warm"
 * (a tooltip is open or closed less than `warmWindow` ms ago) siblings open instantly
 * and the single shared bubble glides between triggers, leaning into the motion.
 * Portaled to <body>, clamped to the viewport, with an arrow and an optional kbd shortcut.
 */
import {
  cloneElement,
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, animate, motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import { displayKeys } from "../../app/shortcuts";
import styles from "./WarmTooltip.module.css";

type Side = "top" | "bottom" | "left" | "right";
type Size = "sm" | "md" | "lg";

export interface WarmTooltipProps {
  content: ReactNode;
  /** Keyboard shortcut hint rendered as a kbd, e.g. "Ctrl+B". */
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  disabled?: boolean;
  /** A single focusable element (button). */
  children: ReactElement;
  /** How long the group stays warm after this tooltip closes, ms. */
  warmWindow?: number;
  size?: Size;
  /** Distance from the trigger, px. Default 8. */
  gap?: number;
  arrow?: boolean;
  /** Class for the wrapping trigger span (it is `display: inline-flex` by default). */
  className?: string;
}

export interface WarmTooltipGroupProps {
  children: ReactNode;
  /** Cold-open delay, ms. Default 400. */
  delay?: number;
  /** Warm period after the last tooltip closes, ms. Default 300. */
  warmWindow?: number;
  /** Glide speed between triggers (0 disables gliding). Default 320. */
  travel?: number;
  /** Max lean in degrees while gliding. Default 3 (kept subtle). */
  lean?: number;
  onWarmChange?: (warm: boolean) => void;
}

export interface WarmTooltipGroupHandle { reset: () => void }

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const LEAN_SPRING = { stiffness: 320, damping: 22, mass: 0.62 };
const SIGN: Record<Side, number> = { top: 1, bottom: -1, left: -1, right: 1 };
const ORIGIN: Record<Side, string> = { top: "center bottom", bottom: "center top", left: "right center", right: "left center" };
const SIZES: Record<Size, { font: number; px: number; py: number }> = {
  sm: { font: 12, px: 9, py: 6 },
  md: { font: 13, px: 11, py: 7 },
  lg: { font: 14, px: 13, py: 8 },
};
const MARGIN = 8;
const HOLD_SLOP = 10;
const SWAP = 0.14;
const SWAP_SHIFT = 10;
const RISE = 4;
const GRACE = 80;
const RADIUS = 8;
const POP_MS = 160;
const POP_SCALE = 0.94;
const POP_BLUR = 4;
const LONG_PRESS = 500;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const horizontal = (side: Side) => side === "top" || side === "bottom";

const anchorOf = (rect: DOMRect, side: Side, gap: number): [number, number] => {
  if (side === "top") return [rect.left + rect.width / 2, rect.top - gap];
  if (side === "bottom") return [rect.left + rect.width / 2, rect.bottom + gap];
  if (side === "left") return [rect.left - gap, rect.top + rect.height / 2];
  return [rect.right + gap, rect.top + rect.height / 2];
};

const layoutOf = (x: number, y: number, width: number, height: number, side: Side) => {
  if (horizontal(side)) {
    const X = clamp(x - width / 2, MARGIN, Math.max(MARGIN, window.innerWidth - MARGIN - width));
    return { X, Y: side === "top" ? y - height : y };
  }
  const Y = clamp(y - height / 2, MARGIN, Math.max(MARGIN, window.innerHeight - MARGIN - height));
  return { X: side === "left" ? x - width : x, Y };
};

interface Swap { dir: number; across: boolean }
const LAYER = {
  enter: ({ dir, across }: Swap) => ({
    opacity: dir === 0 ? 1 : 0,
    x: across ? 0 : SWAP_SHIFT * dir,
    y: across ? SWAP_SHIFT * dir : 0,
    filter: dir === 0 ? "blur(0px)" : "blur(3px)",
  }),
  show: { opacity: 1, x: 0, y: 0, filter: "blur(0px)" },
  exit: ({ dir, across }: Swap) => ({
    opacity: 0,
    x: across ? 0 : -SWAP_SHIFT * dir,
    y: across ? -SWAP_SHIFT * dir : 0,
    filter: "blur(3px)",
  }),
};

interface Payload {
  id: string;
  trigger: HTMLElement;
  content: ReactNode;
  shortcut?: string;
  side: Side;
  gap: number;
  arrow: boolean;
  font: number;
  px: number;
  py: number;
  warmWindow: number;
}
type ShowMode = "cold" | "warm" | "instant";
type GroupState = "open" | "closing" | "closed";

interface GroupApi {
  id: string;
  delay: number;
  warmWindow: number;
  activeId: string | null;
  isWarm: () => boolean;
  show: (p: Payload, mode: ShowMode) => void;
  hide: (id: string, instant: boolean) => void;
  reset: () => void;
}

const GroupContext = createContext<GroupApi | null>(null);

/** Group: first tooltip waits `delay`, siblings open instantly while warm. */
export const WarmTooltipGroup = forwardRef<WarmTooltipGroupHandle, WarmTooltipGroupProps>(function WarmTooltipGroup(
  { delay = 400, warmWindow = 300, travel = 320, lean = 3, onWarmChange, children },
  ref,
) {
  const reduce = useReduceMotion();
  const id = useId();
  const [current, setCurrent] = useState<Payload | null>(null);
  const [state, setState] = useState<GroupState>("closed");
  const st = useRef({
    state: "closed" as GroupState,
    current: null as Payload | null,
    mode: "cold" as ShowMode | "move",
    instant: false,
    warmUntil: -Infinity,
    warm: false,
    swap: { dir: 0, across: false } as Swap,
    closeTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    leaveTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    warmTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  const textRef = useRef<HTMLSpanElement | null>(null);
  const api = useRef({ show: (_p: Payload, _m: ShowMode) => {}, hide: (_id: string, _i: boolean) => {} });

  const ax = useMotionValue(0);
  const ay = useMotionValue(0);
  const w = useMotionValue(0);
  const h = useMotionValue(0);
  const presence = useMotionValue(0);
  const destination = useMotionValue(0);
  const tilt = useTransform([ax, ay, destination], ([x, y, target]: number[]) => {
    const c = st.current.current;
    if (!c || !lean || reduce) return 0;
    const position = horizontal(c.side) ? x : y;
    return Math.tanh((position - target) / 46);
  });
  const leanUnit = useSpring(tilt, LEAN_SPRING);
  const leanDeg = reduce ? 0 : lean;

  const place = useTransform([ax, ay, w, h], ([x, y, width, height]: number[]) => {
    const side = st.current.current ? st.current.current.side : "top";
    const { X, Y } = layoutOf(x, y, width, height, side);
    return `translate(${X}px, ${Y}px)`;
  });
  const arrowAt = useTransform([ax, ay, w, h], ([x, y, width, height]: number[]) => {
    const side = st.current.current ? st.current.current.side : "top";
    const { X, Y } = layoutOf(x, y, width, height, side);
    return horizontal(side) ? clamp(x - X, 10, width - 10) : clamp(y - Y, 10, height - 10);
  });
  const pop = useTransform([presence, leanUnit], ([p, l]: number[]) => {
    const c = st.current.current;
    const side = c ? c.side : "top";
    if (reduce || !c) return "none";
    const scale = POP_SCALE + (1 - POP_SCALE) * p;
    const rise = (1 - p) * RISE * SIGN[side] * (side === "left" ? -1 : 1);
    const rotate = l * leanDeg * SIGN[side];
    const tx = horizontal(side) ? 0 : rise;
    const ty = horizontal(side) ? rise : 0;
    return `translate(${tx}px, ${ty}px) scale(${scale}) rotate(${rotate}deg)`;
  });
  const blur = useTransform(presence, (p) => {
    const c = st.current.current;
    return reduce || !c ? "none" : `blur(${POP_BLUR * (1 - p)}px)`;
  });

  const isWarm = () => st.current.state !== "closed" || now() < st.current.warmUntil;
  const notify = () => {
    const next = isWarm();
    if (next === st.current.warm) return;
    st.current.warm = next;
    onWarmChange?.(next);
  };

  const finishClose = () => {
    st.current.state = "closed";
    st.current.current = null;
    setState("closed");
    setCurrent(null);
    notify();
  };

  api.current.show = (payload, mode) => {
    clearTimeout(st.current.closeTimer);
    clearTimeout(st.current.leaveTimer);
    const prev = st.current.current;
    const fresh = st.current.state === "closed";
    if (prev && prev.id !== payload.id && mode !== "instant" && !reduce && travel > 0) {
      const [px, py] = anchorOf(prev.trigger.getBoundingClientRect(), prev.side, prev.gap);
      const [nx, ny] = anchorOf(payload.trigger.getBoundingClientRect(), payload.side, payload.gap);
      const across = !horizontal(payload.side);
      st.current.swap = { dir: Math.sign(across ? ny - py : nx - px) || 1, across };
    } else {
      st.current.swap = { dir: 0, across: !horizontal(payload.side) };
    }
    st.current.mode = fresh ? mode : mode === "instant" ? "instant" : "move";
    st.current.instant = mode === "instant";
    st.current.current = payload;
    st.current.state = "open";
    setCurrent(payload);
    setState("open");
    notify();
  };

  const beginClose = (instant: boolean) => {
    const c = st.current.current;
    if (!c || st.current.state !== "open") return;
    st.current.state = "closing";
    setState("closing");
    st.current.warmUntil = now() + c.warmWindow;
    clearTimeout(st.current.warmTimer);
    st.current.warmTimer = setTimeout(notify, c.warmWindow + 1);
    if (instant) {
      presence.jump(0);
      finishClose();
      return;
    }
    const closeMs = Math.round(POP_MS * 0.8);
    animate(presence, 0, { duration: closeMs / 1000, ease: EASE_OUT });
    st.current.closeTimer = setTimeout(finishClose, closeMs);
  };

  api.current.hide = (tooltipId, instant) => {
    const c = st.current.current;
    if (!c || c.id !== tooltipId || st.current.state !== "open") return;
    clearTimeout(st.current.leaveTimer);
    if (instant || reduce || st.current.instant) {
      beginClose(true);
      return;
    }
    st.current.leaveTimer = setTimeout(() => beginClose(false), GRACE);
  };

  const group = useMemo<GroupApi>(
    () => ({
      id,
      delay,
      warmWindow,
      activeId: current ? current.id : null,
      isWarm,
      show: (payload, mode) => api.current.show(payload, mode),
      hide: (tooltipId, instant) => api.current.hide(tooltipId, instant),
      reset: () => {
        if (st.current.current) api.current.hide(st.current.current.id, true);
        st.current.warmUntil = -Infinity;
        clearTimeout(st.current.warmTimer);
        notify();
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, delay, warmWindow, current],
  );
  useImperativeHandle(ref, () => ({ reset: group.reset }), [group]);

  useLayoutEffect(() => {
    const c = st.current.current;
    const text = textRef.current;
    if (!c || !text || state !== "open") return;
    const [tx, ty] = anchorOf(c.trigger.getBoundingClientRect(), c.side, c.gap);
    const tw = text.offsetWidth + c.px * 2;
    const th = text.offsetHeight + c.py * 2;
    const mode = st.current.mode;
    destination.set(horizontal(c.side) ? tx : ty);
    if (mode === "move" && !reduce && travel > 0) {
      const frequency = 6000 / travel;
      const spring = { type: "spring", stiffness: frequency ** 2, damping: 1.76 * frequency } as const;
      animate(ax, tx, spring);
      animate(ay, ty, spring);
      animate(w, tw, spring);
      animate(h, th, spring);
      animate(presence, 1, { duration: 0.12, ease: EASE_OUT });
      return;
    }
    leanUnit.jump(0);
    ax.jump(tx);
    ay.jump(ty);
    w.jump(tw);
    h.jump(th);
    if (mode === "cold" && !reduce) {
      presence.jump(0);
      animate(presence, 1, { duration: POP_MS / 1000, ease: EASE_OUT });
    } else {
      presence.jump(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, state]);

  // Follow the trigger on scroll/resize; hide when the window is hidden.
  useEffect(() => {
    if (state === "closed") return undefined;
    let raf = 0;
    const follow = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const c = st.current.current;
        if (!c) return;
        const [tx, ty] = anchorOf(c.trigger.getBoundingClientRect(), c.side, c.gap);
        destination.jump(horizontal(c.side) ? tx : ty);
        leanUnit.jump(0);
        ax.jump(tx);
        ay.jump(ty);
      });
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden" && st.current.current) api.current.hide(st.current.current.id, true);
    };
    window.addEventListener("scroll", follow, { capture: true, passive: true });
    window.addEventListener("resize", follow);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", follow, { capture: true });
      window.removeEventListener("resize", follow);
      document.removeEventListener("visibilitychange", onHidden);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => () => {
    clearTimeout(st.current.closeTimer);
    clearTimeout(st.current.leaveTimer);
    clearTimeout(st.current.warmTimer);
  }, []);

  const side: Side = current ? current.side : "top";
  const arrowStyle = horizontal(side) ? { left: arrowAt } : { top: arrowAt };

  return (
    <GroupContext.Provider value={group}>
      {children}
      {state !== "closed" && current && typeof document !== "undefined"
        ? createPortal(
            <motion.span
              id={id}
              role="tooltip"
              className={styles.tooltip}
              data-side={side}
              style={{
                transform: place,
                width: w,
                height: h,
                ["--wt-radius" as string]: `${RADIUS}px`,
                ["--wt-font" as string]: `${current.font}px`,
                ["--wt-origin" as string]: ORIGIN[side],
              }}
            >
              <motion.span className={styles.box} style={{ transform: pop, opacity: presence, filter: blur }}>
                <AnimatePresence initial={false} custom={st.current.swap}>
                  <motion.span
                    key={current.id}
                    className={styles.layer}
                    custom={st.current.swap}
                    variants={LAYER}
                    initial="enter"
                    animate="show"
                    exit="exit"
                    transition={{ duration: reduce || st.current.instant || !travel ? 0 : SWAP, ease: EASE_OUT }}
                  >
                    <span ref={(el) => { if (el) textRef.current = el; }} className={styles.text}>
                      {current.content}
                      {current.shortcut ? <kbd className={styles.kbd}>{displayKeys(current.shortcut)}</kbd> : null}
                    </span>
                  </motion.span>
                </AnimatePresence>
                {current.arrow ? (
                  <motion.span className={styles.arrow} data-side={side} style={arrowStyle} aria-hidden="true" />
                ) : null}
              </motion.span>
            </motion.span>,
            document.body,
          )
        : null}
    </GroupContext.Provider>
  );
});

interface TriggerProps {
  content: ReactNode;
  shortcut?: string;
  children: ReactElement;
  side: Side;
  delay?: number;
  warmWindow?: number;
  size: Size;
  gap: number;
  arrow: boolean;
  disabled: boolean;
  className?: string;
}

function Trigger({ content, shortcut, children, side, delay, warmWindow, size, gap, arrow, disabled, className }: TriggerProps) {
  const group = useContext(GroupContext)!;
  const id = useId();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const [pressing, setPressing] = useState(false);
  const t = useRef({
    open: undefined as ReturnType<typeof setTimeout> | undefined,
    press: undefined as ReturnType<typeof setTimeout> | undefined,
    press0: null as { x: number; y: number; id: number } | null,
    suppressClick: false,
  });
  const preset = SIZES[size] ?? SIZES.md;
  const coldDelay = delay ?? group.delay;
  const active = group.activeId === id;

  const payload = (): Payload => ({
    id,
    trigger: triggerRef.current!,
    content,
    shortcut,
    side,
    gap,
    arrow,
    font: preset.font,
    px: preset.px,
    py: preset.py,
    warmWindow: warmWindow ?? group.warmWindow,
  });

  const hide = (instant: boolean) => {
    clearTimeout(t.current.open);
    group.hide(id, instant);
  };

  const arm = () => {
    if (group.isWarm()) {
      group.show(payload(), "warm");
      return;
    }
    clearTimeout(t.current.open);
    t.current.open = setTimeout(() => group.show(payload(), "cold"), coldDelay);
  };

  const cancelPress = () => {
    clearTimeout(t.current.press);
    if (!t.current.press0) return;
    t.current.press0 = null;
    setPressing(false);
  };

  useEffect(() => {
    if (disabled) {
      cancelPress();
      hide(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  // Keep the open bubble's content in sync if it changes while shown (e.g. a ticking timer).
  useEffect(() => {
    if (active && triggerRef.current) group.show(payload(), "instant");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, shortcut]);

  useEffect(() => {
    if (!active) return undefined;
    const onOutside = (e: PointerEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) hide(false);
    };
    const onEscape = (e: KeyboardEvent) => { if (e.key === "Escape") hide(true); };
    document.addEventListener("keydown", onEscape);
    document.addEventListener("pointerdown", onOutside, true);
    return () => {
      document.removeEventListener("keydown", onEscape);
      document.removeEventListener("pointerdown", onOutside, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => () => {
    clearTimeout(t.current.open);
    clearTimeout(t.current.press);
  }, []);

  const handlers = disabled
    ? {}
    : {
        onPointerEnter: (e: ReactPointerEvent) => { if (e.pointerType !== "touch" && e.buttons === 0) arm(); },
        onPointerLeave: (e: ReactPointerEvent) => { if (e.pointerType !== "touch") hide(false); },
        onPointerDown: (e: ReactPointerEvent<HTMLSpanElement>) => {
          if (e.pointerType === "mouse") {
            hide(false);
            return;
          }
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          t.current.press0 = { x: e.clientX, y: e.clientY, id: e.pointerId };
          setPressing(true);
          t.current.press = setTimeout(() => {
            t.current.suppressClick = true;
            t.current.press0 = null;
            setPressing(false);
            group.show(payload(), "cold");
          }, LONG_PRESS);
        },
        onPointerMove: (e: ReactPointerEvent) => {
          const p = t.current.press0;
          if (p && p.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > HOLD_SLOP) cancelPress();
        },
        onPointerUp: cancelPress,
        onPointerCancel: cancelPress,
        onContextMenu: (e: ReactMouseEvent) => { if (t.current.press0) e.preventDefault(); },
        onClickCapture: (e: ReactMouseEvent) => {
          if (!t.current.suppressClick) return;
          t.current.suppressClick = false;
          e.preventDefault();
          e.stopPropagation();
        },
        onFocus: (e: ReactFocusEvent) => {
          if ((e.target as HTMLElement).matches?.(":focus-visible")) {
            clearTimeout(t.current.open);
            group.show(payload(), "instant");
          }
        },
        onBlur: () => hide(true),
        onKeyDown: (e: ReactKeyboardEvent) => { if (e.key === "Escape") hide(true); },
      };

  const childProps = children.props as { "aria-describedby"?: string };
  const described = childProps["aria-describedby"];

  return (
    <span
      ref={triggerRef}
      className={`${styles.trigger}${className ? ` ${className}` : ""}`}
      data-pressing={pressing ? "" : undefined}
      {...handlers}
    >
      {cloneElement(children as ReactElement<{ "aria-describedby"?: string }>, {
        "aria-describedby": active ? [described, group.id].filter(Boolean).join(" ") : described,
      })}
    </span>
  );
}

export function WarmTooltip({
  content,
  shortcut,
  children,
  side = "top",
  delay,
  warmWindow,
  size = "md",
  gap = 8,
  arrow = true,
  disabled = false,
  className,
}: WarmTooltipProps) {
  const context = useContext(GroupContext);
  const props: TriggerProps = { content, shortcut, children, side, delay, warmWindow, size, gap, arrow, disabled, className };
  if (context) return <Trigger {...props} />;
  return (
    <WarmTooltipGroup delay={delay} warmWindow={warmWindow}>
      <Trigger {...props} />
    </WarmTooltipGroup>
  );
}
