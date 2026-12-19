/** Left panel: mini month navigator, subject filters, connected calendars, unscheduled tasks (drag onto the grid). */
import type { PointerEvent as ReactPointerEvent } from "react";
import { addMonths, format, isSameDay, isSameMonth } from "date-fns";
import { ChevronLeft, ChevronRight, Eye, EyeOff, GripVertical } from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { toDateKey } from "../../lib/dates";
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
}

export function SidePanel(p: SidePanelProps) {
  const today = new Date();
  const { days } = monthGrid(p.miniMonth);
  const activeFrom = p.activeDays[0]?.getTime() ?? 0;
  const activeTo = p.activeDays[p.activeDays.length - 1]?.getTime() ?? -1;

  return (
    <aside className={s.side} aria-label="Calendar navigation">
      <section className={s.mini}>
        <div className={s.miniHead}>
          <span className={s.miniTitle}>{format(p.miniMonth, "MMMM yyyy")}</span>
          <IconButton label="Previous month" onClick={() => p.onMiniMonth(addMonths(p.miniMonth, -1))}><ChevronLeft size={15} /></IconButton>
          <IconButton label="Next month" onClick={() => p.onMiniMonth(addMonths(p.miniMonth, 1))}><ChevronRight size={15} /></IconButton>
        </div>
        <div className={s.miniGrid} role="grid">
          {days.slice(0, 7).map((d) => <span key={`h${d.getTime()}`} className={s.miniDow}>{format(d, "EEEEE")}</span>)}
          {days.map((d) => {
            const t = d.getTime();
            const key = toDateKey(d);
            return (
              <button key={t} type="button" role="gridcell"
                className={cx(s.miniDay, !isSameMonth(d, p.miniMonth) && s.outside, t >= activeFrom && t <= activeTo && s.miniActive,
                  isSameDay(d, today) && s.miniToday)}
                aria-label={format(d, "EEEE, MMMM d")}
                onClick={() => p.onPickDay(d)}>
                {d.getDate()}
                {p.dotKeys.has(key) && <span className={s.miniDot} />}
              </button>
            );
          })}
        </div>
      </section>

      <section className={s.sideSection}>
        <h3 className={s.sideLabel}>Subjects</h3>
        {[...p.subjects, { id: NO_SUBJECT, name: "No subject", color: "", sort_order: 1e9 }].map((sub) => {
          const off = p.hidden.has(sub.id);
          return (
            <button key={sub.id} type="button" className={cx(s.subjectRow, off && s.subjectOff)} aria-pressed={!off}
              onClick={() => p.onToggleSubject(sub.id)}>
              {sub.id === NO_SUBJECT ? <span className={s.noDot} /> : <ColorDot color={sub.color} />}
              <span className={s.ellipsis}>{sub.name}</span>
              {off ? <EyeOff size={14} className={s.subjectEye} /> : <Eye size={14} className={s.subjectEye} />}
            </button>
          );
        })}
      </section>

      <AccountsGroup accounts={p.accounts} calendars={p.calendars} />

      <section className={cx(s.sideSection, s.sideTasks)}>
        <h3 className={s.sideLabel}>Unscheduled tasks <span className={s.count}>{p.unscheduled.length}</span></h3>
        {p.unscheduled.length === 0 ? (
          <p className={s.quiet}>Nothing waiting. Enjoy the quiet. Tasks without a due date land here.</p>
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
