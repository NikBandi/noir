/**
 * Continuous day timeline for the Today header. Virtually infinite in both directions: position is a motion value in
 * *day units* (left edge of the viewport), and only a window of ~3 weeks around it is in the DOM.
 * Input: vertical/horizontal wheel and trackpad, click-drag with Apple-style momentum (projection d = 0.998), ‹ › glide a
 * week, "Today" glides home. A soft snap to a whole day happens only once motion settles. ←/→ move the selection.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useMotionValueEvent, useTransform, type AnimationPlaybackControls } from "motion/react";
import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cx } from "../../components/ui";
import { spring, useReduceMotion } from "../../lib/motion";
import { startOfDayMs, toDateKey } from "../../lib/dates";
import type { Todo } from "../todos/repo";
import { eventsOnDay, useEventsRange } from "./data";
import s from "./Today.module.css";

/** Day 0 is a Monday, so week starts are multiples of 7. */
const ANCHOR = new Date(2024, 0, 1);
const VISIBLE = 7;
const BUFFER = 7;
/** Apple's scroll deceleration rate per ms → time constant ≈ 500 ms, travel = v · 0.499 s. */
const DECEL = 0.998;
const TIME_CONSTANT = -1 / Math.log(DECEL);
const POWER = DECEL / (1 - DECEL) / 1000;

const dayIndex = (key: string) => differenceInCalendarDays(parseISO(key), ANCHOR);
const dayAt = (i: number) => addDays(ANCHOR, i);
const weekStartOf = (i: number) => Math.floor(i / 7) * 7;

export function DayStrip({ now, tasks, selected, onSelect }: {
  now: Date; tasks: Todo[]; selected: string; onSelect: (key: string) => void;
}) {
  const reduce = useReduceMotion();
  const today = toDateKey(now);
  const todayIdx = dayIndex(today);
  const selIdx = dayIndex(selected);


  const viewportRef = useRef<HTMLDivElement>(null);
  // Pixel width of one day, for pointer and wheel maths only. Layout uses percentages of the strip instead, so when
  // the strip resizes (a sidebar toggling) the days move in the same layout pass, not a frame later via this state.
  const [dayW, setDayW] = useState(120);
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setDayW(Math.max(1, el.clientWidth / VISIBLE)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Position in days (left edge). Starts on the selected day's week.
  const pos = useMotionValue(weekStartOf(selIdx));
  // The track is as wide as the strip, so a percentage translate is pos days of strip width.
  const x = useTransform(() => `${-pos.get() * (100 / VISIBLE)}%`);
  const [base, setBase] = useState(() => Math.floor(pos.get()));
  useMotionValueEvent(pos, "change", (v) => {
    const b = Math.floor(v);
    setBase((p) => (p === b ? p : b));
  });

  // ---- motion helpers ------------------------------------------------------------------------------
  const anim = useRef<AnimationPlaybackControls | null>(null);
  const target = useRef(pos.get());
  /** rAF follower for wheel input: eases pos toward target.current every frame, retargeting without restarting. */
  const follow = useRef(0);
  const stopFollow = () => { cancelAnimationFrame(follow.current); follow.current = 0; };
  const stop = () => { anim.current?.stop(); anim.current = null; stopFollow(); };
  const glideTo = (to: number, soft = false) => {
    stop();
    target.current = to;
    if (live.current.reduce) { pos.set(to); return; }
    // Soft = the resting settle: long and critically damped so it reads as the strip coming to rest, not a snap.
    anim.current = animate(pos, to, soft ? { type: "spring", visualDuration: 0.6, bounce: 0 } : { ...spring.default, visualDuration: 0.45 });
  };
  const snapSoon = useRef(0);
  /** Settle onto a whole day, but only once the wheel has gone quiet and the strip has (almost) stopped moving. */
  const settleWhenIdle = (delay: number) => {
    window.clearTimeout(snapSoon.current);
    snapSoon.current = window.setTimeout(() => {
      if (follow.current || Math.abs(pos.getVelocity()) > 0.5) { settleWhenIdle(60); return; }
      const p = pos.get();
      const to = Math.round(p);
      if (Math.abs(to - p) > 0.002) glideTo(to, true);
      else { pos.set(to); target.current = to; }
    }, delay);
  };
  useEffect(() => () => { stop(); window.clearTimeout(snapSoon.current); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the selection in view when it changes from outside (Up next, Esc, midnight, keyboard).
  const lastSel = useRef(selIdx);
  useEffect(() => {
    if (lastSel.current === selIdx) return;
    lastSel.current = selIdx;
    const left = Math.round(target.current);
    if (selIdx < left || selIdx > left + VISIBLE - 1) glideTo(weekStartOf(selIdx));
  }, [selIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- wheel / trackpad (non-passive so the page doesn't scroll) -------------------------------------
  const live = useRef({ dayW, reduce });
  live.current = { dayW, reduce };
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!dx) return;
      e.preventDefault();
      const px = dx * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1);
      const { dayW: w, reduce: r } = live.current;
      // Notched mouse wheels jump ~100px: accumulate a target and ease toward it every frame (no per-notch restart).
      // Trackpads stream small deltas: follow 1:1.
      const coarse = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
      // Continue from the in-flight wheel target; any other animation (glide, inertia, settle) is taken over from
      // where pos is *now*, never from that animation's endpoint.
      const from = follow.current ? target.current : pos.get();
      anim.current?.stop(); anim.current = null;
      target.current = from + px / w;
      if (coarse && !r) {
        if (!follow.current) {
          let last = performance.now();
          const tick = (now: number) => {
            const dt = Math.min(64, now - last);
            last = now;
            const p = pos.get();
            const d = target.current - p;
            if (Math.abs(d) < 0.001) { pos.set(target.current); follow.current = 0; return; }
            pos.set(p + d * (1 - Math.exp(-dt / 90))); // exponential approach: critically damped, never overshoots
            follow.current = requestAnimationFrame(tick);
          };
          follow.current = requestAnimationFrame(tick);
        }
      } else {
        stopFollow();
        pos.set(target.current);
      }
      settleWhenIdle(r ? 0 : 220);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- drag with momentum ------------------------------------------------------------------------------
  const drag = useRef<{ id: number; x0: number; p0: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const onPointerDown = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    stop();
    window.clearTimeout(snapSoon.current);
    drag.current = { id: e.pointerId, x0: e.clientX, p0: pos.get(), moved: false };
  };
  const onPointerMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    if (!d.moved) {
      if (Math.abs(dx) < 4) return;
      d.moved = true;
      viewportRef.current?.setPointerCapture(e.pointerId);
    }
    pos.set(d.p0 - dx / dayW);
  };
  const onPointerUp = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) return;
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    const v = pos.getVelocity(); // days/s
    if (reduce) { glideTo(Math.round(pos.get())); return; }
    // Glide with exponential decay to the projected endpoint, landing softly on a whole day.
    const projected = pos.get() + v * POWER;
    target.current = Math.round(projected);
    stop();
    anim.current = animate(pos, target.current, {
      type: "inertia", velocity: v, power: POWER, timeConstant: TIME_CONSTANT, modifyTarget: Math.round, restDelta: 0.001,
    });
  };

  // ---- data for the rendered window ---------------------------------------------------------------------
  const first = base - BUFFER;
  const count = VISIBLE + BUFFER * 2 + 1;
  // Fetch events in 4-week chunks aligned to a fortnight so scrolling refetches rarely.
  const chunk = Math.floor(first / 14) * 14;
  const fromMs = startOfDayMs(dayAt(chunk));
  const toMs = startOfDayMs(dayAt(chunk + 42));
  const events = useEventsRange(fromMs, toMs);
  // A day's dots match what picking it shows: past days list what was finished then, today and later what is due.
  // An unfinished task from a past day is overdue and shows on today's list, so it doesn't mark its old date.
  const tasksByDay = useMemo(() => {
    const m = new Map<string, number>();
    const bump = (k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    for (const t of tasks) {
      if (t.done) { if (t.done_at) { const k = toDateKey(new Date(t.done_at)); if (k < today) bump(k); } }
      else if (t.due_date && t.due_date >= today) bump(t.due_date);
    }
    return m;
  }, [tasks, today]);

  const centerIdx = base + Math.floor(VISIBLE / 2);
  const month = format(dayAt(centerIdx), "MMM yyyy");
  const todayInView = todayIdx >= base && todayIdx < base + VISIBLE; // base..base+VISIBLE-1 are on screen at rest
  const showToday = !todayInView || selected !== today;

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = toDateKey(dayAt(selIdx + (e.key === "ArrowLeft" ? -1 : 1)));
    onSelect(next);
    requestAnimationFrame(() => viewportRef.current?.querySelector<HTMLElement>(`[data-day="${next}"]`)?.focus({ preventScroll: true }));
  };

  return (
    <nav className={s.strip} aria-label="Days">
      <div className={s.stripBar}>
        <div className={s.stripMonth} aria-live="polite">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={month} initial={{ opacity: 0, y: reduce ? 0 : 4 }} animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reduce ? 0 : -4 }} transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}>
              {month}
            </motion.span>
          </AnimatePresence>
        </div>
        <div className={s.stripTools}>
          <AnimatePresence initial={false}>
            {showToday && (
              <motion.button key="today" type="button" className={s.todayPill}
                initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                onClick={() => { onSelect(today); glideTo(weekStartOf(todayIdx)); }}>
                Today
              </motion.button>
            )}
          </AnimatePresence>
          <button type="button" className={s.stripNav} aria-label="Previous week"
            onClick={() => glideTo(Math.round(target.current) - 7)}><ChevronLeft size={15} /></button>
          <button type="button" className={s.stripNav} aria-label="Next week"
            onClick={() => glideTo(Math.round(target.current) + 7)}><ChevronRight size={15} /></button>
        </div>
      </div>

      <div ref={viewportRef} className={s.stripViewport} onKeyDown={onKey}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onClickCapture={(e) => { if (suppressClick.current) { e.stopPropagation(); e.preventDefault(); } }}>
        <motion.div className={s.stripTrack} style={{ x }}>
          {Array.from({ length: count }, (_, k) => {
            const i = first + k;
            const d = dayAt(i);
            const key = toDateKey(d);
            const open = tasksByDay.get(key) ?? 0;
            const evs = events ? eventsOnDay(events, d).length : 0;
            const isSel = key === selected;
            const taskText = key < today ? `${open} done` : `${open} open ${open === 1 ? "task" : "tasks"}`;
            const label = `${format(d, "EEEE, MMMM d")}: ${taskText}, ${evs} ${evs === 1 ? "event" : "events"}`;
            return (
              <button key={i} type="button" data-day={key} aria-pressed={isSel} aria-label={label} title={label}
                tabIndex={isSel ? 0 : -1} style={{ left: `${(i * 100) / VISIBLE}%`, width: `${100 / VISIBLE}%` }}
                className={cx(s.sDay, key === today && s.sToday, isSel && s.sSel, key < today && s.sPast, d.getDate() === 1 && s.sFirst)}
                onClick={() => onSelect(key)}>
                <span className={s.sName}>{format(d, "EEE")}</span>
                <span className={s.sNum}>{format(d, "d")}</span>
                <span className={s.sDots} aria-hidden>
                  {Array.from({ length: Math.min(open, 3) }, (_, j) => <i key={`t${j}`} className={s.dotTask} />)}
                  {Array.from({ length: Math.min(evs, 3) }, (_, j) => <i key={`e${j}`} className={s.dotEvent} />)}
                  {(open > 3 || evs > 3) && <span className={s.dotMore}>+</span>}
                </span>
              </button>
            );
          })}
        </motion.div>
      </div>
    </nav>
  );
}
