/** Left panel: mini month navigator, subject filters, connected calendars, unscheduled tasks (drag onto the grid). */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useNow } from "../../lib/clock";
import { AnimatePresence, motion } from "motion/react";
import { addMonths, format, isSameDay, isSameMonth } from "date-fns";
import { ChevronLeft, ChevronRight, Eye, EyeOff, GripVertical } from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { toDateKey } from "../../lib/dates";
import { dur, ease, spring, useMotionLevel, useReduceMotion } from "../../lib/motion";
import type { Todo } from "../todos/repo";
import type { Subject } from "../todos/subjects";
import { monthGrid } from "./calUtils";
import { AccountsGroup } from "./sync/AccountsGroup";
import type { AccountRow, CalendarRow } from "./sync/store";
import s from "./Calendar.module.css";

export const NO_SUBJECT = "__none__";

export interface SidePanelProps {
  miniMonth: Date;
  onMiniMonth: (d: Date) => void;
  /** Days currently shown in the main grid (highlighted). */
  activeDays: Date[];
  dotKeys: Set<string>;
  onPickDay: (d: Date) => void;
  subjects: Subject[];
  hidden: Set<string>;
  onToggleSubject: (id: string) => void;
  unscheduled: Todo[];
  subjectById: Record<string, Subject>;
  onTaskPointerDown: (t: Todo, e: ReactPointerEvent) => void;
  draggingTaskId: string | null;
  accounts: AccountRow[];
  calendars: CalendarRow[];
  /** False until subjects, tasks and accounts have loaded: the lower sections stay invisible until then, so they
   *  fade in at their final place instead of jumping as each list arrives. */
  ready: boolean;
}

// `custom` is the paging shift (px, signed): AnimatePresence hands the exiting grid the latest one.
const miniVariants = {
  enter: (x: number) => ({ opacity: 0, x }),
  show: { opacity: 1, x: 0 },
  leave: (x: number) => ({ opacity: 0, x: -x }),
};

export function SidePanel(p: SidePanelProps) {
  const today = useNow(60_000);
  const { days } = monthGrid(p.miniMonth);
  const activeFrom = p.activeDays[0]?.getTime() ?? 0;
  const activeTo = p.activeDays[p.activeDays.length - 1]?.getTime() ?? -1;
  const single = p.activeDays.length === 1 ? p.activeDays[0] : null;
  const reduce = useReduceMotion();

  // The band sits on the row holding the first visible day. It glides only when that week changes (not when the
  // month is paged or the panel resizes): rows are a fixed 32px apart, so there is nothing to re-measure.
  const firstIdx = p.activeDays[0] ? days.findIndex((d) => isSameDay(d, p.activeDays[0])) : -1;
  const row = firstIdx < 0 ? -1 : Math.floor(firstIdx / 7);
  const weekKey = row < 0 ? "" : toDateKey(days[row * 7]);
  const monthKey = toDateKey(p.miniMonth);
  const prev = useRef({ weekKey, monthKey });
  const glide = !reduce && prev.current.weekKey !== "" && prev.current.weekKey !== weekKey && prev.current.monthKey === monthKey;
  useEffect(() => { prev.current = { weekKey, monthKey }; }, [weekKey, monthKey]);

  // Month paging crossfades the 6-week grid: the old one fades out while the new one slides in a few px from the
  // side it came from. Both sit in one grid cell, so nothing re-lays out mid-flight.
  const { level } = useMotionLevel();
  const monthDir = useRef(0);
  const lastMonth = useRef(p.miniMonth.getTime());
  if (lastMonth.current !== p.miniMonth.getTime()) {
    monthDir.current = Math.sign(p.miniMonth.getTime() - lastMonth.current);
    lastMonth.current = p.miniMonth.getTime();
  }
  const shift = reduce ? 0 : monthDir.current * 12;
  const gridT = level === "off" ? { duration: 0 } : { duration: dur.quick, ease: ease.out };

  return (
    <aside className={s.side} aria-label="Calendar navigation" data-ready={p.ready ? "" : undefined}>
      <section className={s.mini}>
        <div className={s.miniHead}>
          <span className={s.miniTitle}>{format(p.miniMonth, "MMMM yyyy")}</span>
          <IconButton label="Previous month" onClick={() => p.onMiniMonth(addMonths(p.miniMonth, -1))}><ChevronLeft size={15} /></IconButton>
          <IconButton label="Next month" onClick={() => p.onMiniMonth(addMonths(p.miniMonth, 1))}><ChevronRight size={15} /></IconButton>
        </div>
        <div className={s.miniDows} aria-hidden>
          {days.slice(0, 7).map((d) => <span key={`h${d.getTime()}`} className={s.miniDow}>{format(d, "EEEEE")}</span>)}
        </div>
        <div className={s.miniStage}>
        <AnimatePresence initial={false} custom={shift}>
        <motion.div key={monthKey} className={s.miniGrid} role="grid"
          custom={shift} variants={miniVariants} initial="enter" animate="show" exit="leave"
          transition={gridT}>
          {row >= 0 && (
            <motion.span className={s.miniBand} aria-hidden initial={false}
              animate={{ y: row * 32 }} transition={glide ? spring.default : { duration: 0 }} />
          )}
          {days.map((d) => {
            const t = d.getTime();
            const key = toDateKey(d);
            return (
              <button key={t} type="button" role="gridcell"
                className={cx(s.miniDay, !isSameMonth(d, p.miniMonth) && s.outside, t >= activeFrom && t <= activeTo && s.miniActive,
                  single && isSameDay(d, single) && s.miniSel, isSameDay(d, today) && s.miniToday)}
                aria-label={format(d, "EEEE, MMMM d")}
                onClick={() => p.onPickDay(d)}>
                {d.getDate()}
                {p.dotKeys.has(key) && <span className={s.miniDot} />}
              </button>
            );
          })}
        </motion.div>
        </AnimatePresence>
        </div>
      </section>

      <section className={s.sideSection}>
        <h3 className={s.sideLabel}>Subjects</h3>
        {[...p.subjects, { id: NO_SUBJECT, name: "No subject", color: "", sort_order: 1e9 }].map((sub) => {
          const off = p.hidden.has(sub.id);
          return (
            <button key={sub.id} type="button" className={cx(s.subjectRow, off && s.subjectOff)} aria-pressed={!off}
              title={off ? "Hidden · click to show" : "Shown · click to hide"} onClick={() => p.onToggleSubject(sub.id)}>
              {sub.id === NO_SUBJECT ? <span className={s.noDot} /> : <ColorDot color={sub.color} />}
              <span className={s.ellipsis}>{sub.name}</span>
              {off ? <EyeOff size={14} className={s.subjectEye} /> : <Eye size={14} className={s.subjectEye} />}
            </button>
          );
        })}
      </section>

      <AccountsGroup accounts={p.accounts} calendars={p.calendars} />

      <section className={cx(s.sideSection, s.sideTasks)}>
        <h3 className={s.sideLabel}>Unscheduled <span className={s.count}>{p.unscheduled.length}</span></h3>
        {p.unscheduled.length === 0 ? (
          <p className={s.quiet}>Nothing waiting</p>
        ) : (
          <ul className={s.taskList}>
            {p.unscheduled.map((t) => {
              const sub = t.subject_id ? p.subjectById[t.subject_id] : undefined;
              return (
                <li key={t.id} className={cx(s.taskItem, p.draggingTaskId === t.id && s.taskItemDragging)}
                  onPointerDown={(e) => p.onTaskPointerDown(t, e)} title="Drag onto the calendar">
                  <GripVertical size={13} className={s.grip} />
                  {sub && <ColorDot color={sub.color} />}
                  <span className={s.ellipsis}>{t.title}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}
