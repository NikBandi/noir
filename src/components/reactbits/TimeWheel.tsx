/**
 * React Bits "Time Wheel", translated to Noir's monochrome tokens.
 * TimeWheel: hour/minute (+ AM/PM) scroll wheel, value always 24h.
 * WheelPicker: generic single-column wheel (used for durations).
 *
 * Every column is driven by a continuous "position" (a float index). Drag, wheel,
 * tap and keys all resolve to an integer target, which is reached with a soft spring.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { animate, useMotionValue, useMotionValueEvent } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import styles from "./TimeWheel.module.css";

type Controls = { stop: () => void };

const SNAP = { type: "spring", duration: 0.32, bounce: 0.14 } as const;
const ROW_H = { md: 36, lg: 64 } as const;
const RENDER_RADIUS = 3; // rows drawn on each side of the centre
const MAX_CARRY = 7; // max rows a flick may travel past release
const TAP_SLOP = 4; // px of movement before a press becomes a drag

const mod = (n: number, m: number) => ((n % m) + m) % m;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/* ------------------------------------------------------------------------- */
/* WheelColumn: one scrollable, snapping column                               */
/* ------------------------------------------------------------------------- */

interface WheelColumnProps {
  count: number;
  index: number;
  onIndexChange: (i: number) => void;
  render: (i: number) => ReactNode;
  valueText: (i: number) => string;
  valueNow: (i: number) => number;
  label: string;
  rowH: number;
  loop?: boolean;
  className?: string;
}

function WheelColumn({
  count,
  index,
  onIndexChange,
  render,
  valueText,
  valueNow,
  label,
  rowH,
  loop = false,
  className,
}: WheelColumnProps) {
  const reduce = useReduceMotion();
  const pos = useMotionValue(index);
  const [p, setP] = useState(index);
  useMotionValueEvent(pos, "change", setP);

  const ref = useRef<HTMLDivElement>(null);
  const anim = useRef<Controls | null>(null);
  const target = useRef(index); // integer, unbounded when looping
  const emitted = useRef(index); // last index reported to / received from the parent
  const onChangeRef = useRef(onIndexChange);
  onChangeRef.current = onIndexChange;
  const [dragging, setDragging] = useState(false);

  const settle = useCallback(
    (to: number) => {
      anim.current?.stop();
      target.current = to;
      if (reduce) pos.set(to);
      else anim.current = animate(pos, to, SNAP);
    },
    [pos, reduce],
  );

  /** Nearest unbounded position whose item is `i`. */
  const nearest = useCallback(
    (i: number, from: number) => {
      if (!loop) return i;
      const base = Math.round(from) - mod(Math.round(from), count);
      const cands = [base + i - count, base + i, base + i + count];
      return cands.reduce((a, b) => (Math.abs(b - from) < Math.abs(a - from) ? b : a));
    },
    [loop, count],
  );

  const select = useCallback(
    (t: number) => {
      const to = loop ? Math.round(t) : clamp(Math.round(t), 0, count - 1);
      settle(to);
      const i = loop ? mod(to, count) : to;
      if (i !== emitted.current) {
        emitted.current = i;
        onChangeRef.current(i);
      }
    },
    [loop, count, settle],
  );
  const selectRef = useRef(select);
  selectRef.current = select;

  // Follow external value changes.
  useEffect(() => {
    emitted.current = index;
    const cur = target.current;
    const curIdx = loop ? mod(cur, count) : cur;
    if (curIdx !== index) settle(nearest(index, pos.get()));
  }, [index, count, loop, nearest, settle, pos]);

  useEffect(() => () => anim.current?.stop(), []);

  // Mouse wheel / trackpad: each ~65% of a row of delta moves one row.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let acc = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      acc += e.deltaMode === 1 ? e.deltaY * rowH : e.deltaY;
      const step = rowH * 0.65;
      const n = Math.trunc(acc / step);
      if (n !== 0) {
        acc -= n * step;
        selectRef.current(target.current + clamp(n, -MAX_CARRY, MAX_CARRY));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [rowH]);

  // Pointer drag with flick momentum; a press that barely moves is a tap.
  const drag = useRef<{ y0: number; p0: number; moved: boolean; samples: { t: number; y: number }[] } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    anim.current?.stop();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    drag.current = { y0: e.clientY, p0: pos.get(), moved: false, samples: [{ t: e.timeStamp, y: e.clientY }] };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dy = e.clientY - d.y0;
    if (!d.moved && Math.abs(dy) > TAP_SLOP) {
      d.moved = true;
      setDragging(true);
    }
    if (!d.moved) return;
    let raw = d.p0 - dy / rowH;
    if (!loop) {
      // rubber-band past the ends
      if (raw < 0) raw *= 0.3;
      else if (raw > count - 1) raw = count - 1 + (raw - (count - 1)) * 0.3;
    }
    pos.set(raw);
    d.samples.push({ t: e.timeStamp, y: e.clientY });
    while (d.samples.length > 2 && e.timeStamp - d.samples[0].t > 100) d.samples.shift();
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (!d.moved) {
      if (cancelled) return select(target.current);
      const rect = e.currentTarget.getBoundingClientRect();
      const off = Math.round((e.clientY - (rect.top + rect.height / 2)) / rowH);
      return select(target.current + off);
    }
    const first = d.samples[0];
    const dt = e.timeStamp - first.t;
    const rowsPerSec = dt > 0 && !cancelled ? (-(e.clientY - first.y) / rowH) * (1000 / dt) : 0;
    const carry = clamp(rowsPerSec * 0.12, -MAX_CARRY, MAX_CARRY);
    select(pos.get() + carry);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = target.current;
    let next: number | null = null;
    switch (e.key) {
      case "ArrowUp": next = t + 1; break;
      case "ArrowDown": next = t - 1; break;
      case "PageUp": next = t + 5; break;
      case "PageDown": next = t - 5; break;
      case "Home": next = nearest(0, t); break;
      case "End": next = nearest(count - 1, t); break;
    }
    if (next === null) return;
    e.preventDefault();
    select(next);
  };

  const current = loop ? mod(target.current, count) : clamp(target.current, 0, count - 1);
  const center = Math.round(p);
  const rows: ReactNode[] = [];
  for (let k = center - RENDER_RADIUS; k <= center + RENDER_RADIUS; k++) {
    if (!loop && (k < 0 || k >= count)) continue;
    const d = k - p;
    const ad = Math.min(Math.abs(d), RENDER_RADIUS);
    const style: CSSProperties = {
      transform: reduce
        ? `translateY(${d * rowH}px)`
        : `translateY(${d * rowH}px) rotateX(${clamp(-d * 18, -70, 70)}deg) scale(${1 - ad * 0.07})`,
      opacity: Math.max(0, 1 - ad * 0.32),
    };
    rows.push(
      <div key={k} className={styles.row} style={style} data-active={k === center || undefined}>
        {render(loop ? mod(k, count) : k)}
      </div>,
    );
  }

  return (
    <div
      ref={ref}
      className={`${styles.column} ${className ?? ""}`}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={valueNow(current)}
      aria-valuetext={valueText(current)}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endDrag(e, false)}
      onPointerCancel={(e) => endDrag(e, true)}
      onKeyDown={onKeyDown}
    >
      <div className={styles.rows} aria-hidden="true">
        {rows}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* TimeWheel                                                                  */
/* ------------------------------------------------------------------------- */

export interface TimeValue { hours: number; minutes: number } // 24h

export interface TimeWheelProps {
  value: TimeValue;
  onChange: (v: TimeValue) => void;
  /** Show 12h with AM/PM column. Value stays 24h. Default true. */
  use12h?: boolean;
  minuteStep?: number; // default 1
  size?: "md" | "lg";
  /** Accessible name for the whole picker. Default "Time". */
  label?: string;
  className?: string;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function TimeWheel({
  value,
  onChange,
  use12h = true,
  minuteStep = 1,
  size = "md",
  label = "Time",
  className,
}: TimeWheelProps) {
  const rowH = ROW_H[size];
  const step = clamp(Math.floor(minuteStep) || 1, 1, 60);
  const minutes = useMemo(() => Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step), [step]);

  const latest = useRef(value);
  latest.current = value;
  const emit = (patch: Partial<TimeValue>) => onChange({ ...latest.current, ...patch });

  const hours = mod(Math.floor(value.hours), 24);
  const pm = hours >= 12;
  const minuteIdx = mod(Math.round(value.minutes / step), minutes.length);

  const hourCol = use12h ? (
    <WheelColumn
      count={12}
      index={hours % 12}
      loop
      rowH={rowH}
      label="Hour"
      onIndexChange={(i) => emit({ hours: i + (latest.current.hours >= 12 ? 12 : 0) })}
      render={(i) => pad2(i === 0 ? 12 : i)}
      valueText={(i) => String(i === 0 ? 12 : i)}
      valueNow={(i) => (i === 0 ? 12 : i)}
      className={styles.digits}
    />
  ) : (
    <WheelColumn
      count={24}
      index={hours}
      loop
      rowH={rowH}
      label="Hour"
      onIndexChange={(i) => emit({ hours: i })}
      render={pad2}
      valueText={String}
      valueNow={(i) => i}
      className={styles.digits}
    />
  );

  return (
    <div
      className={`${styles.wheel} ${className ?? ""}`}
      data-size={size}
      role="group"
      aria-label={label}
      style={{ "--row": `${rowH}px` } as CSSProperties}
    >
      <div className={styles.band} aria-hidden="true" />
      {hourCol}
      <span className={styles.sep} aria-hidden="true">:</span>
      <WheelColumn
        count={minutes.length}
        index={minuteIdx}
        loop
        rowH={rowH}
        label="Minute"
        onIndexChange={(i) => emit({ minutes: minutes[i] })}
        render={(i) => pad2(minutes[i])}
        valueText={(i) => String(minutes[i])}
        valueNow={(i) => minutes[i]}
        className={styles.digits}
      />
      {use12h && (
        <WheelColumn
          count={2}
          index={pm ? 1 : 0}
          rowH={rowH}
          label="AM or PM"
          onIndexChange={(i) => emit({ hours: (latest.current.hours % 12) + (i === 1 ? 12 : 0) })}
          render={(i) => (i === 0 ? "AM" : "PM")}
          valueText={(i) => (i === 0 ? "AM" : "PM")}
          valueNow={(i) => i}
          className={styles.period}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* WheelPicker                                                                */
/* ------------------------------------------------------------------------- */

export interface WheelPickerProps<T extends string | number> {
  items: T[];
  value: T;
  onChange: (v: T) => void;
  format?: (v: T) => string;
  /** Small caption to the right, e.g. "min". */
  suffix?: string;
  size?: "md" | "lg";
  /** Wrap around at the ends. Default false. */
  loop?: boolean;
  /** Accessible name. Defaults to the suffix, else "Value". */
  label?: string;
  className?: string;
}

export function WheelPicker<T extends string | number>({
  items,
  value,
  onChange,
  format,
  suffix,
  size = "md",
  loop = false,
  label,
  className,
}: WheelPickerProps<T>) {
  if (items.length === 0) return null;
  const rowH = ROW_H[size];
  const fmt = format ?? ((v: T) => String(v));
  const found = items.indexOf(value);
  const index = found < 0 ? 0 : found;
  const width = Math.max(2, ...items.map((i) => fmt(i).length));

  return (
    <div
      className={`${styles.wheel} ${className ?? ""}`}
      data-size={size}
      style={{ "--row": `${rowH}px`, "--chars": width } as CSSProperties}
    >
      <div className={styles.band} aria-hidden="true" />
      <WheelColumn
        count={items.length}
        index={index}
        loop={loop}
        rowH={rowH}
        label={label ?? suffix ?? "Value"}
        onIndexChange={(i) => onChange(items[i])}
        render={(i) => fmt(items[i])}
        valueText={(i) => (suffix ? `${fmt(items[i])} ${suffix}` : fmt(items[i]))}
        valueNow={(i) => (typeof items[i] === "number" ? (items[i] as number) : i)}
        className={styles.digits}
      />
      {suffix && <span className={styles.suffix} aria-hidden="true">{suffix}</span>}
    </div>
  );
}
