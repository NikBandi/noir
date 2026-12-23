/** Day / Week time grid: all-day row, 00–24 grid with 15-minute snapping, drag to create / move / resize. */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useNow } from "../../lib/clock";
import { useReduceMotion } from "../../lib/motion";
import { addDays, format, isSameDay } from "date-fns";
import { CopyPlus, Link2, SquarePen, Trash2 } from "lucide-react";
import { contextActions, separator, toast, type MenuItem } from "../../app/contextMenu";
import { cx } from "../../components/ui";
import { chipStyle } from "../../lib/palette";
import { toDateKey } from "../../lib/dates";
import { createEvent, deleteEvent, restoreEvent, type CalEvent } from "./events";
import {
  HOUR_H, MIN_MS, SNAP_MIN, atMinutes, fmtHour, fmtRange, fmtTime, isAllDayish, layoutDay, minutesOfDay, onDay, snap,
} from "./calUtils";
import { AllDayEventChip, TaskChip, eventColor, type CalViewProps } from "./shared";
import s from "./Calendar.module.css";

type Drag =
  | { kind: "create"; col: number; anchor: number; cur: number }
  | { kind: "move"; ev: CalEvent; downAbs: number; x0: number; y0: number; moved: boolean; start: number; end: number; locked: boolean }
  | { kind: "resize"; ev: CalEvent; end: number };

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MOVE_SLOP = 4;

/** Right-click items for an event block (time grid, all-day row, month pills). Selects the event too. */
export function eventContextActions(ev: CalEvent, p: Pick<CalViewProps, "onSelect" | "onOpen" | "onDraft" | "canEdit">) {
  return contextActions((): MenuItem[] => {
    p.onDraft(null);
    p.onSelect(ev.id);
    const title = ev.title || "(No title)";
    return [
      { label: "Edit", icon: <SquarePen />, onSelect: () => p.onOpen(ev) },
      {
        label: "Duplicate", icon: <CopyPlus />,
        onSelect: async () => {
          // Same calendar when it can take new events (else Noir). Not linked to the task: that stays one block.
          const place = p.canEdit(ev) && ev.calendar_id
            ? { source: ev.source, calendar_id: ev.calendar_id }
            : { source: "noir" as const, calendar_id: null };
          try {
            const copy = await createEvent({
              title: ev.title, start_at: ev.start_at, end_at: ev.end_at, all_day: ev.all_day,
              description: ev.description, location: ev.location, subject_id: ev.subject_id, ...place,
            });
            p.onSelect(copy.id);
          } catch (err) {
            console.error(err);
            toast("Couldn't duplicate the event. Try again.");
          }
        },
      },
      ...(p.canEdit(ev) ? [separator, {
        label: "Delete", icon: <Trash2 />, shortcut: "Del", danger: true,
        onSelect: async () => {
          p.onSelect(null);
          try {
            await deleteEvent(ev.id);
          } catch (err) {
            console.error(err);
            p.onSelect(ev.id); // it is still there: keep it selected
            toast("Couldn't delete the event. Try again.");
            return;
          }
          toast(`Deleted “${title}”`, { undo: () => void restoreEvent(ev.id) });
        },
      } satisfies MenuItem] : []),
    ];
  });
}

/** Last scroll-to-now request already served (module scope: survives the remount on view switch). */
let handledNowScroll = 0;

export function TimeGrid(props: CalViewProps) {
  const { days, events, tasks, subjectById, todoById, calendarById, canEdit, selectedId, draft, taskPreview, dropDateKey,
    onSelect, onOpen, onDraft, onChangeTime, onToggleTask, onPickDay } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const colRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => { dragRef.current = d; setDragState(d); };
  const nowMs = useNow(30_000).getTime();
  const today = new Date(nowMs);

  // First paint: scroll to ~7am.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 7 * HOUR_H - 12;
  }, []);

  // Glide to the current time when the page asks (Today, or switching to Day/Week on today). Each request is
  // handled once, even though switching views remounts the grid.
  const reduce = useReduceMotion();
  const scrollToNow = props.scrollToNow ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !scrollToNow || scrollToNow === handledNowScroll) return;
    handledNowScroll = scrollToNow;
    const now = new Date();
    if (!days.some((d) => isSameDay(d, now))) return;
    const top = Math.max(0, (now.getHours() * 60 + now.getMinutes()) * HOUR_H / 60 - el.clientHeight / 3);
    el.scrollTo({ top, behavior: reduce || props.scrollToNowInstant ? "auto" : "smooth" });
  }, [scrollToNow]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bring a new draft (e.g. from the N shortcut) into view.
  useEffect(() => {
    if (!draft || draft.all_day) return;
    scrollRef.current?.querySelector("[data-cal-draft]")?.scrollIntoView({ block: "nearest" });
  }, [draft]);

  /** Column index + minutes-of-day under a viewport point. */
  const hit = (x: number, y: number) => {
    const cols = colRefs.current;
    let idx = 0;
    for (let i = 0; i < cols.length; i++) {
      const r = cols[i]?.getBoundingClientRect();
      if (r && x >= r.left) idx = i;
    }
    const r = cols[idx]?.getBoundingClientRect();
    const min = r ? ((y - r.top) / HOUR_H) * 60 : 0;
    return { col: Math.min(idx, days.length - 1), min: Math.max(0, Math.min(24 * 60, min)) };
  };

  const absAt = (col: number, min: number) => atMinutes(days[col], min);

  const beginWindowDrag = (onUp: (d: Drag) => void) => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const h = hit(e.clientX, e.clientY);
      if (d.kind === "create") {
        setDrag({ ...d, cur: h.min });
      } else if (d.kind === "move") {
        if (d.locked) return; // read-only calendar: click / double-click only
        const moved = d.moved || Math.abs(e.clientX - d.x0) > MOVE_SLOP || Math.abs(e.clientY - d.y0) > MOVE_SLOP;
        if (!moved) return;
        const delta = Math.round((absAt(h.col, h.min) - d.downAbs) / (SNAP_MIN * MIN_MS)) * SNAP_MIN * MIN_MS;
        setDrag({ ...d, moved, start: d.ev.start_at + delta, end: d.ev.end_at + delta });
      } else {
        const end = Math.max(d.ev.start_at + SNAP_MIN * MIN_MS, absAt(h.col, snap(h.min)));
        setDrag({ ...d, end });
      }
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", esc, true);
      const d = dragRef.current;
      setDrag(null);
      if (d && commit) onUp(d);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); finish(false); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", esc, true);
  };

  const onColumnDown = (e: ReactPointerEvent, col: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const hadFocus = selectedId || draft;
    const { min } = hit(e.clientX, e.clientY);
    const anchor = snap(min, "floor");
    setDrag({ kind: "create", col, anchor, cur: min });
    beginWindowDrag((d) => {
      if (d.kind !== "create") return;
      const [a, b] = createSpan(d.anchor, d.cur);
      const dragged = Math.abs(d.cur - (d.anchor + SNAP_MIN / 2)) > SNAP_MIN / 2;
      if (!dragged && hadFocus) { onSelect(null); onDraft(null); return; }
      const start = absAt(col, a);
      const end = dragged ? absAt(col, b) : start + 60 * MIN_MS;
      onSelect(null);
      onDraft({ start_at: start, end_at: end, all_day: false });
    });
  };

  const onEventDown = (e: ReactPointerEvent, ev: CalEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const h = hit(e.clientX, e.clientY);
    setDrag({ kind: "move", ev, downAbs: absAt(h.col, h.min), x0: e.clientX, y0: e.clientY, moved: false, start: ev.start_at, end: ev.end_at, locked: !canEdit(ev) });
    beginWindowDrag((d) => {
      if (d.kind !== "move") return;
      if (!d.moved) {
        if (selectedId === ev.id) onOpen(ev);
        else { onDraft(null); onSelect(ev.id); }
        return;
      }
      onSelect(ev.id);
      if (d.start !== ev.start_at) onChangeTime(ev, d.start, d.end);
    });
  };

  const onResizeDown = (e: ReactPointerEvent, ev: CalEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setDrag({ kind: "resize", ev, end: ev.end_at });
    beginWindowDrag((d) => {
      if (d.kind !== "resize") return;
      onSelect(ev.id);
      if (d.end !== ev.end_at) onChangeTime(ev, ev.start_at, d.end);
    });
  };

  // Apply the live drag preview to the event being dragged.
  const shown = events.map((ev) => {
    if (drag?.kind === "move" && drag.ev.id === ev.id && drag.moved) return { ...ev, start_at: drag.start, end_at: drag.end };
    if (drag?.kind === "resize" && drag.ev.id === ev.id) return { ...ev, end_at: drag.end };
    return ev;
  });
  const timed = shown.filter((ev) => !isAllDayish(ev));
  const allDay = shown.filter(isAllDayish);
  const dragging = drag?.kind === "move" && drag.moved ? drag.ev.id : drag?.kind === "resize" ? drag.ev.id : null;
  const cols = `56px repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <div className={s.tg} data-dragging={dragging ? "" : undefined}>
      <div className={s.tgHead} style={{ gridTemplateColumns: cols }}>
        <div className={s.tgGutterHead} />
        {days.map((d) => {
          const isToday = isSameDay(d, today);
          return (
            <button key={d.getTime()} type="button" className={cx(s.tgDayHead, isToday && s.isToday)} onClick={() => onPickDay(d)}
              title={format(d, "EEEE, MMMM d")}>
              <span className={s.tgDow}>{format(d, "EEE")}</span>
              <span className={s.tgDate}>{format(d, "d")}</span>
            </button>
          );
        })}
      </div>

      <div className={s.tgAllDay} style={{ gridTemplateColumns: cols }}>
        <div className={s.tgGutterLabel}>all-day</div>
        {days.map((d) => {
          const key = toDateKey(d);
          const evs = allDay.filter((ev) => onDay(ev, d));
          const dayTasks = tasks.filter((t) => t.due_date === key);
          const isDraft = draft?.all_day && onDay(draft, d);
          return (
            <div key={key} className={cx(s.tgAllDayCell, isSameDay(d, today) && s.todayCol, dropDateKey === key && s.dropTarget)}
              data-cal-date={key}
              onDoubleClick={(e) => { if (e.target === e.currentTarget) onDraft({ start_at: d.getTime(), end_at: addDays(d, 1).getTime(), all_day: true }); }}
              onPointerDown={(e) => { if (e.target === e.currentTarget && e.button === 0) { onSelect(null); } }}>
              {evs.map((ev) => (
                <span key={ev.id} style={{ display: "contents" }} {...eventContextActions(ev, props)}>
                  <AllDayEventChip ev={ev} color={eventColor(ev, subjectById, calendarById)} selected={selectedId === ev.id}
                    onClick={() => (selectedId === ev.id ? onOpen(ev) : (onDraft(null), onSelect(ev.id)))} onDoubleClick={() => onOpen(ev)} />
                </span>
              ))}
              {dayTasks.map((t) => (
                <TaskChip key={t.id} todo={t} color={subjectById[t.subject_id ?? ""]?.color} onToggle={() => onToggleTask(t)} />
              ))}
              {isDraft && <div className={cx(s.adChip, s.draftChip)} data-cal-draft>{draft?.title || "New event"}</div>}
            </div>
          );
        })}
      </div>

      <div ref={scrollRef} className={s.tgScroll}>
        <div className={s.tgBody} style={{ gridTemplateColumns: cols, height: 24 * HOUR_H }}>
          <div className={s.tgGutter}>
            {HOURS.map((h) => h > 0 && (
              <span key={h} className={s.tgHour} style={{ top: h * HOUR_H }}>{fmtHour(h)}</span>
            ))}
          </div>
          {days.map((d, col) => {
            const dayStart = d.getTime();
            const nextStart = atMinutes(d, 24 * 60);
            const segs = layoutDay(
              timed.filter((ev) => onDay(ev, d)).map((ev) => ({
                item: ev,
                top: ev.start_at <= dayStart ? 0 : minutesOfDay(ev.start_at),
                bottom: ev.end_at >= nextStart ? 24 * 60 : minutesOfDay(ev.end_at),
              })),
            );
            const isToday = isSameDay(d, today);
            const createHere = drag?.kind === "create" && drag.col === col ? createSpan(drag.anchor, drag.cur) : null;
            const draftHere = !createHere && draft && !draft.all_day && onDay(draft, d)
              ? [draft.start_at <= dayStart ? 0 : minutesOfDay(draft.start_at), draft.end_at >= nextStart ? 1440 : minutesOfDay(draft.end_at)] : null;
            const previewHere = taskPreview && onDay(taskPreview, d) && taskPreview.start_at >= dayStart
              ? [minutesOfDay(taskPreview.start_at), taskPreview.end_at >= nextStart ? 1440 : minutesOfDay(taskPreview.end_at)] : null;
            return (
              <div key={dayStart} ref={(el) => { colRefs.current[col] = el; }}
                className={cx(s.tgCol, isToday && s.todayCol)}
                data-cal-col={dayStart}
                onPointerDown={(e) => onColumnDown(e, col)}>
                {segs.map((p) => {
                  const ev = p.item;
                  const color = eventColor(ev, subjectById, calendarById);
                  const editable = canEdit(ev);
                  const h = Math.max(((p.bottom - p.top) / 60) * HOUR_H, 18);
                  const short = h < 38;
                  const endsHere = ev.end_at <= nextStart;
                  const linked = ev.todo_id ? todoById[ev.todo_id] : undefined;
                  return (
                    <div key={ev.id}
                      className={cx(s.ev, short && s.evShort, selectedId === ev.id && s.selected, dragging === ev.id && s.evDragging)}
                      data-source={ev.source} data-readonly={editable ? undefined : ""}
                      style={{
                        top: (p.top / 60) * HOUR_H + 1,
                        height: h - 2,
                        left: `calc(${(p.col / p.cols) * 100}% + 2px)`,
                        width: `calc(${100 / p.cols}% - 4px)`,
                      }}
                      onPointerDown={(e) => onEventDown(e, ev)}
                      onDoubleClick={(e) => { e.stopPropagation(); onOpen(ev); }}
                      {...eventContextActions(ev, props)}
                      title={`${ev.title || "(No title)"}\n${fmtRange(ev.start_at, ev.end_at)}`}>
                      <span className={s.evBar} style={chipStyle(color)} data-none={!color || undefined} />
                      {short ? (
                        <div className={s.evLine}>
                          <span className={s.evTitle}>{ev.title || "(No title)"}</span>
                          <span className={s.evTime}>{fmtTime(ev.start_at)}</span>
                        </div>
                      ) : (
                        <>
                          <div className={s.evTitle}>{linked && <Link2 size={11} className={s.evIcon} />}{ev.title || "(No title)"}</div>
                          <div className={s.evTime}>{fmtRange(ev.start_at, ev.end_at)}</div>
                        </>
                      )}
                      {endsHere && editable && <div className={s.evResize} onPointerDown={(e) => onResizeDown(e, ev)} />}
                    </div>
                  );
                })}
                {createHere && <GhostBlock top={createHere[0]} bottom={createHere[1]} label={fmtRange(absAt(col, createHere[0]), absAt(col, createHere[1]))} />}
                {draftHere && <GhostBlock top={draftHere[0]} bottom={draftHere[1]} label={draft?.title || "New event"} sub={fmtRange(draft!.start_at, draft!.end_at)} draft />}
                {previewHere && <GhostBlock top={previewHere[0]} bottom={previewHere[1]} label={taskPreview!.title ?? ""} sub={fmtRange(taskPreview!.start_at, taskPreview!.end_at)} dashed />}
                {isToday && (
                  <div className={s.nowLine} style={{ transform: `translateY(${(minutesOfDay(nowMs) / 60) * HOUR_H}px)` }} aria-hidden>
                    <span className={s.nowDot} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** [start, end] minutes for a create-drag from `anchor` (snapped) to the pointer at `cur`. */
function createSpan(anchor: number, cur: number): [number, number] {
  if (cur >= anchor) return [anchor, Math.min(1440, Math.max(anchor + SNAP_MIN, snap(cur, "ceil")))];
  return [snap(cur, "floor"), Math.min(1440, anchor + SNAP_MIN)];
}

function GhostBlock({ top, bottom, label, sub, draft, dashed }: { top: number; bottom: number; label: string; sub?: string; draft?: boolean; dashed?: boolean }) {
  const h = Math.max(((bottom - top) / 60) * HOUR_H, 18);
  return (
    <div className={cx(s.ghost, dashed && s.ghostDashed)} style={{ top: (top / 60) * HOUR_H + 1, height: h - 2 }}
      data-cal-draft={draft || undefined}>
      <div className={s.evTitle}>{label}</div>
      {sub && h >= 38 && <div className={s.evTime}>{sub}</div>}
    </div>
  );
}
