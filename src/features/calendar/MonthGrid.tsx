/** Month view: 6-week grid that fills the available height, with pills and "+N more". */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNow } from "../../lib/clock";
import { addDays, format, isSameDay, isSameMonth } from "date-fns";
import { cx } from "../../components/ui";
import { chipStyle } from "../../lib/palette";
import { toDateKey } from "../../lib/dates";
import { fmtTime, isAllDayish, onDay } from "./calUtils";
import { AllDayEventChip, TaskChip, eventColor, type CalViewProps } from "./shared";
import { eventContextActions } from "./TimeGrid";
import s from "./Calendar.module.css";

const ITEM_H = 22; // pill height + gap
const HEAD_H = 28; // date number row

export function MonthGrid(props: CalViewProps & { month: Date }) {
  const { days, month, events, tasks, subjectById, calendarById, selectedId, draft, dropDateKey, onSelect, onOpen, onDraft, onToggleTask, onPickDay } = props;
  const gridRef = useRef<HTMLDivElement>(null);
  const [rowH, setRowH] = useState(110);
  const clickTimer = useRef<number | undefined>(undefined);
  const today = useNow(60_000);

  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => setRowH(el.clientHeight / 6);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => () => window.clearTimeout(clickTimer.current), []);

  const fit = Math.max(1, Math.floor((rowH - HEAD_H - 4) / ITEM_H));
  const weekdays = days.slice(0, 7);

  return (
    <div className={s.month}>
      <div className={s.monthHead}>
        {weekdays.map((d) => <div key={d.getTime()} className={s.monthDow}>{format(d, "EEE")}</div>)}
      </div>
      <div ref={gridRef} className={s.monthGrid}>
        {days.map((d) => {
          const key = toDateKey(d);
          const dayEvents = events.filter((ev) => onDay(ev, d));
          const allDay = dayEvents.filter(isAllDayish);
          const timed = dayEvents.filter((ev) => !isAllDayish(ev));
          const dayTasks = tasks.filter((t) => t.due_date === key);
          const items: ReactNode[] = [
            ...allDay.map((ev) => (
              <span key={ev.id} style={{ display: "contents" }} {...eventContextActions(ev, props)}>
                <AllDayEventChip compact ev={ev} color={eventColor(ev, subjectById, calendarById)} selected={selectedId === ev.id}
                  onClick={() => (selectedId === ev.id ? onOpen(ev) : (onDraft(null), onSelect(ev.id)))} onDoubleClick={() => onOpen(ev)} />
              </span>
            )),
            ...dayTasks.map((t) => (
              <TaskChip key={t.id} compact todo={t} color={subjectById[t.subject_id ?? ""]?.color} onToggle={() => onToggleTask(t)} />
            )),
            ...timed.map((ev) => {
              const color = eventColor(ev, subjectById, calendarById);
              return (
                <button key={ev.id} type="button" className={cx(s.monthTimed, selectedId === ev.id && s.selected)} data-source={ev.source}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); if (selectedId === ev.id) onOpen(ev); else { onDraft(null); onSelect(ev.id); } }}
                  onDoubleClick={(e) => { e.stopPropagation(); onOpen(ev); }}
                  {...eventContextActions(ev, props)}
                  title={ev.title || "(No title)"}>
                  <span className={s.monthDot} style={chipStyle(color)} data-none={!color || undefined} />
                  <span className={s.monthTime}>{fmtTime(ev.start_at)}</span>
                  <span className={s.ellipsis}>{ev.title || "(No title)"}</span>
                </button>
              );
            }),
          ];
          if (draft && onDay(draft, d) && d.getTime() <= draft.start_at + 1) {
            items.push(<div key="draft" className={cx(s.adChip, s.draftChip, s.compact)} data-cal-draft>{draft.title || "New event"}</div>);
          }
          const overflow = items.length > fit;
          const shown = overflow ? items.slice(0, fit - 1) : items;
          const isToday = isSameDay(d, today);
          return (
            <div key={key}
              className={cx(s.monthCell, !isSameMonth(d, month) && s.outside, isToday && s.todayCol, dropDateKey === key && s.dropTarget)}
              data-cal-date={key}
              onClick={(e) => {
                window.clearTimeout(clickTimer.current);
                // Clicking the new-event chip, or anywhere while a draft is open, must not jump to Day view.
                if (draft || (e.target as HTMLElement).closest("[data-cal-draft]")) return;
                clickTimer.current = window.setTimeout(() => onPickDay(d), 230);
              }}
              onDoubleClick={() => {
                window.clearTimeout(clickTimer.current);
                onSelect(null);
                onDraft({ start_at: d.getTime(), end_at: addDays(d, 1).getTime(), all_day: true });
              }}>
              <div className={s.monthDate}>
                <span className={cx(s.monthNum, isToday && s.monthNumToday)}>{d.getDate() === 1 ? format(d, "MMM d") : d.getDate()}</span>
              </div>
              <div className={s.monthItems}>
                {shown}
                {overflow && (
                  <button type="button" className={s.more} onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); window.clearTimeout(clickTimer.current); onPickDay(d); }}>
                    +{items.length - shown.length} more
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
