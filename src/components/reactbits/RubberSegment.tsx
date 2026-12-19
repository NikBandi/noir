/**
 * React Bits "Rubber Segment", translated to Noir's monochrome tokens.
 * The active pill's two edges are separate springs: the leading edge leaps to the
 * target first and the trailing edge follows a beat later, so the pill stretches
 * across the gap and then squashes into place. Labels under the pill are inverted
 * with a clip-path copy, so text stays crisp mid-flight.
 */
import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import styles from "./RubberSegment.module.css";

export interface SegmentOption<T extends string> { value: T; label: string }

export interface RubberSegmentProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
  size?: "sm" | "md" | "lg";
  label?: string; // aria-label for the group
  className?: string;
}

type Controls = { stop: () => void };

const LEAD = { type: "spring", duration: 0.3, bounce: 0.28 } as const;
const TRAIL = { type: "spring", duration: 0.5, bounce: 0.24, delay: 0.06 } as const;

export function RubberSegment<T extends string>({
  options,
  value,
  onChange,
  size = "md",
  label,
  className,
}: RubberSegmentProps<T>) {
  const reduce = useReduceMotion();
  const trackRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Pill edges in px from the track's padding edge, plus track width.
  const left = useMotionValue(0);
  const right = useMotionValue(0);
  const width = useMotionValue(0);
  const clipPath = useTransform([left, right, width], ([l, r, w]: number[]) =>
    r <= l
      ? "inset(50% 50%)"
      : `inset(var(--inset) ${Math.max(0, w - r)}px var(--inset) ${Math.max(0, l)}px round var(--pill-r))`,
  );

  const active = options.findIndex((o) => o.value === value);
  const prevActive = useRef<number | null>(null);
  const anims = useRef<Controls[]>([]);

  const measure = useCallback((i: number) => {
    const track = trackRef.current;
    const el = itemRefs.current[i];
    if (!track) return null;
    if (!el) return { l: 0, r: 0, w: track.clientWidth };
    return { l: el.offsetLeft, r: el.offsetLeft + el.offsetWidth, w: track.clientWidth };
  }, []);

  const jump = useCallback(
    (i: number) => {
      const m = measure(i);
      if (!m) return;
      anims.current.forEach((a) => a.stop());
      width.set(m.w);
      left.set(m.l);
      right.set(m.r);
    },
    [measure, left, right, width],
  );

  // Move the pill when the active option changes.
  useLayoutEffect(() => {
    const from = prevActive.current;
    prevActive.current = active;
    if (from === null || from === active || active < 0 || from < 0 || reduce) return jump(active);
    const m = measure(active);
    if (!m) return;
    anims.current.forEach((a) => a.stop());
    width.set(m.w);
    const forward = active > from;
    anims.current = [
      animate(forward ? right : left, forward ? m.r : m.l, LEAD),
      animate(forward ? left : right, forward ? m.l : m.r, TRAIL),
    ];
  }, [active, reduce, jump, measure, left, right, width]);

  // Keep the pill glued to its option when the track resizes (fonts, layout).
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => jump(prevActive.current ?? -1));
    ro.observe(track);
    return () => ro.disconnect();
  }, [jump]);

  useLayoutEffect(() => () => anims.current.forEach((a) => a.stop()), []);

  const focusAt = (i: number) => {
    const n = options.length;
    const idx = ((i % n) + n) % n;
    itemRefs.current[idx]?.focus();
    if (options[idx].value !== value) onChange(options[idx].value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (options.length === 0) return;
    const cur = active < 0 ? 0 : active;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
        focusAt(cur + 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        focusAt(cur - 1);
        break;
      case "Home":
        focusAt(0);
        break;
      case "End":
        focusAt(options.length - 1);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={label}
      className={`${styles.track} ${className ?? ""}`}
      data-size={size}
      onKeyDown={onKeyDown}
    >
      {options.map((o, i) => (
        <motion.button
          key={o.value}
          ref={(el) => {
            itemRefs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === active}
          tabIndex={i === (active < 0 ? 0 : active) ? 0 : -1}
          className={styles.item}
          data-active={i === active || undefined}
          onClick={() => onChange(o.value)}
          whileTap={reduce ? undefined : { scale: 0.95 }}
          transition={{ type: "spring", duration: 0.25, bounce: 0.4 }}
        >
          {o.label}
        </motion.button>
      ))}
      <motion.div className={styles.pill} style={{ clipPath }} aria-hidden="true">
        {options.map((o) => (
          <span key={o.value} className={styles.pillItem}>
            {o.label}
          </span>
        ))}
      </motion.div>
    </div>
  );
}
