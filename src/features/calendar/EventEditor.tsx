/** Quick-create popover and the full event editor modal. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { ChevronDown, Check, ListChecks, Lock, X } from "lucide-react";
import { Button, Checkbox, Chip, ColorDot, Field, IconButton, Input, Modal, TextArea, cx } from "../../components/ui";
import { TimeWheel, type TimeValue } from "../../components/reactbits";
import { toDateKey } from "../../lib/dates";
import type { Todo } from "../todos/repo";
import type { Subject } from "../todos/subjects";
import type { CalEvent, EventPatch } from "./events";
import { MIN_MS, fmtRange } from "./calUtils";
import type { Draft } from "./shared";
import { CalendarPicker, type CalendarChoice } from "./sync/CalendarPicker";
import type { AccountRow, CalendarRow } from "./sync/store";
import { motion, useIsPresent } from "motion/react";
import { dur, ease, spring } from "../../lib/motion";
import s from "./Calendar.module.css";

// ---- subject picker -------------------------------------------------------------------------------

export function SubjectPicker({ subjects, value, onChange }: { subjects: Subject[]; value: string | null; onChange: (id: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cur = subjects.find((x) => x.id === value);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open]);
  const pick = (id: string | null) => { onChange(id); setOpen(false); };
  return (
    <div ref={ref} className={s.picker}>
      <button type="button" className={s.pickerBtn} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } }}>
        {cur ? <ColorDot color={cur.color} /> : <span className={s.noDot} />}
        <span className={s.ellipsis}>{cur?.name ?? "No subject"}</span>
        <ChevronDown size={14} className={s.pickerChevron} />
      </button>
      {open && (
        <ul className={s.pickerList} role="listbox">
          {[{ id: null as string | null, name: "No subject", color: "" }, ...subjects].map((o) => (
            <li key={o.id ?? "none"} role="option" aria-selected={o.id === value}>
              <button type="button" className={s.pickerOpt} onClick={() => pick(o.id)}>
                {o.id ? <ColorDot color={o.color} /> : <span className={s.noDot} />}
                <span className={s.ellipsis}>{o.name}</span>
                {o.id === value && <Check size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- quick editor ---------------------------------------------------------------------------------

export function QuickEditor({ draft, subjects, calendars = [], defaultCalendarId = "noir", onChange, onSave, onMore, onClose }: {
  draft: Draft;
  subjects: Subject[];
  /** Calendar choices (Noir + writable remote calendars); the picker shows when there is more than Noir. */
  calendars?: CalendarChoice[];
  defaultCalendarId?: string;
  onChange: (d: Draft) => void;
  onSave: (d: Draft) => void;
  onMore: (d: Draft) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });
  const present = useIsPresent();
  const presentRef = useRef(present);
  presentRef.current = present;
  /** While it animates out the popup is still clickable: a second Save / Enter would create the event twice. */
  const saved = useRef(false);
  const save = () => {
    if (saved.current || !presentRef.current) return;
    saved.current = true;
    onSave(draft);
  };
  const change = (d: Draft) => { if (presentRef.current && !saved.current) onChange(d); };

  // Anchor beside the draft block, flipping to the left and clamping to the window.
  useLayoutEffect(() => {
    const place = () => {
      const pop = ref.current;
      if (!pop) return;
      const anchor = document.querySelector("[data-cal-draft]")?.getBoundingClientRect();
      const w = pop.offsetWidth, h = pop.offsetHeight, vw = window.innerWidth, vh = window.innerHeight, m = 12;
      if (!anchor) { setPos({ left: (vw - w) / 2, top: (vh - h) / 3 }); return; }
      let left = anchor.right + 10;
      if (left + w > vw - m) left = anchor.left - w - 10;
      if (left < m) left = Math.min(vw - w - m, Math.max(m, anchor.left));
      let top = Math.min(Math.max(m, anchor.top), vh - h - m);
      let origin = left >= anchor.right ? "left top" : left + w <= anchor.left ? "right top" : "center top";
      if (left === Math.max(m, anchor.left) && anchor.bottom + h + 10 < vh) { top = anchor.bottom + 8; origin = "left top"; }
      setPos({ left, top, transformOrigin: origin });
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true); // the grid may scroll the draft into view
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true); };
  }, [draft.start_at, draft.end_at, draft.all_day]);

  // Click outside closes (the grid may immediately open a new draft).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!presentRef.current || ref.current?.contains(t) || t.closest("[data-cal-draft]")) return; // exiting: ignore
      onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  const when = draft.all_day
    ? `${format(draft.start_at, "EEE, MMM d")}${toDateKey(new Date(draft.end_at - 1)) !== toDateKey(new Date(draft.start_at)) ? ` – ${format(draft.end_at - 1, "EEE, MMM d")}` : ""} · All day`
    : `${format(draft.start_at, "EEE, MMM d")} · ${fmtRange(draft.start_at, draft.end_at)}`;

  return (
    <motion.div ref={ref} className={s.pop} style={pos} role="dialog" aria-label="New event"
      initial={{ opacity: 0, scale: 0.97, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0, transition: spring.snappy }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: dur.quick, ease: ease.out } }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      }}>
      <div className={s.popHead}>
        <Input autoFocus placeholder="New event" value={draft.title ?? ""} className={s.popTitle}
          onChange={(e) => change({ ...draft, title: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); save(); } }} />
        <IconButton label="Close" onClick={onClose}><X size={15} /></IconButton>
      </div>
      <div className={s.popWhen}>{when}</div>
      <SubjectPicker subjects={subjects} value={draft.subject_id ?? null} onChange={(id) => change({ ...draft, subject_id: id })} />
      {calendars.length > 1 && (
        <CalendarPicker choices={calendars} value={draft.calendar_id ?? defaultCalendarId} onChange={(id) => change({ ...draft, calendar_id: id })} />
      )}
      <div className={s.popActions}>
        <Button size="sm" variant="ghost" onClick={() => onMore(draft)}>More</Button>
        <Button size="sm" variant="primary" onClick={save}>Save</Button>
      </div>
    </motion.div>
  );
}

// ---- full editor ----------------------------------------------------------------------------------

export type EditTarget = { kind: "new"; draft: Draft } | { kind: "edit"; event: CalEvent };

/** Everything the form holds. `calendar_id` only for new events. */
export type EventFormValues = Required<Pick<EventPatch, "title" | "start_at" | "end_at" | "all_day" | "subject_id" | "description" | "location">>
  & { calendar_id?: string };
/**
 * Save callback. `changed` holds only what the user changed against the event as it was when the form
 * opened (empty for new events), so a save doesn't overwrite fields a sync pulled in meanwhile.
 */
export type EventSaveHandler = (target: EditTarget, values: EventFormValues, changed: EventPatch) => void;

const toTV = (ms: number): TimeValue => { const d = new Date(ms); return { hours: d.getHours(), minutes: d.getMinutes() }; };
const combine = (dateKey: string, t: TimeValue) => { const d = parseISO(dateKey); d.setHours(t.hours, t.minutes, 0, 0); return d.getTime(); };
/** The [start, end) the form's fields describe (all-day: local midnights, end exclusive). */
function spanOf(allDay: boolean, startDate: string, startTime: TimeValue, endDate: string, endTime: TimeValue) {
  if (allDay) {
    return { start: parseISO(startDate).getTime(), end: addDays(parseISO(endDate < startDate ? startDate : endDate), 1).getTime() };
  }
  return { start: combine(startDate, startTime), end: combine(endDate, endTime) };
}

interface CalendarProps {
  /** Calendar choices for new events (Noir + writable remote calendars). */
  calendars?: CalendarChoice[];
  defaultCalendarId?: string;
  calendarById?: Record<string, CalendarRow>;
  accountById?: Record<string, AccountRow>;
}

export function EventModal({ target, subjects, todoById, onClose, onSave, onDelete, ...cal }: CalendarProps & {
  target: EditTarget | null;
  subjects: Subject[];
  todoById: Record<string, Todo>;
  onClose: () => void;
  onSave: EventSaveHandler;
  onDelete: (ev: CalEvent) => void;
}) {
  return (
    <Modal open={!!target} onClose={onClose} title={target?.kind === "edit" ? "Edit event" : "New event"}>
      {target && <EventForm key={target.kind === "edit" ? target.event.id : `new${target.draft.start_at}`} target={target}
        subjects={subjects} todoById={todoById} onClose={onClose} onSave={onSave} onDelete={onDelete} {...cal} />}
    </Modal>
  );
}

function EventForm({ target, subjects, todoById, onClose, onSave, onDelete, calendars = [], defaultCalendarId = "noir", calendarById = {}, accountById = {} }: CalendarProps & {
  target: EditTarget;
  subjects: Subject[];
  todoById: Record<string, Todo>;
  onClose: () => void;
  onSave: EventSaveHandler;
  onDelete: (ev: CalEvent) => void;
}) {
  const src = target.kind === "edit" ? target.event : { ...target.draft, description: "", location: "" };
  const [title, setTitle] = useState(src.title ?? "");
  const [allDay, setAllDay] = useState(src.all_day);
  const [startDate, setStartDate] = useState(toDateKey(new Date(src.start_at)));
  const [startTime, setStartTime] = useState(toTV(src.start_at));
  // All-day end is exclusive midnight: show the last day instead.
  const [endDate, setEndDate] = useState(toDateKey(new Date(src.all_day ? Math.max(src.start_at, src.end_at - 1) : src.end_at)));
  const [endTime, setEndTime] = useState(toTV(src.all_day ? src.start_at + 60 * MIN_MS : src.end_at));
  const [subjectId, setSubjectId] = useState<string | null>(src.subject_id ?? null);
  const [description, setDescription] = useState(src.description ?? "");
  const [location, setLocation] = useState(src.location ?? "");
  const todo = src.todo_id ? todoById[src.todo_id] : undefined;
  const [calendarId, setCalendarId] = useState(target.kind === "new" ? target.draft.calendar_id ?? defaultCalendarId : "");
  // Existing events stay in their calendar; read-only calendars (holidays, shared) can't be edited.
  const remoteCal = target.kind === "edit" && target.event.calendar_id ? calendarById[target.event.calendar_id] : undefined;
  const readOnly = !!remoteCal && !remoteCal.can_write;

  const { start, end } = spanOf(allDay, startDate, startTime, endDate, endTime);
  // The times as the form first showed them, derived the same way, so untouched times never count as changed.
  const [initial] = useState(() => spanOf(allDay, startDate, startTime, endDate, endTime));
  const badRange = !allDay && end <= start;
  const invalid = badRange || readOnly;

  const save = () => {
    if (invalid) return;
    const values: EventFormValues = {
      title: title.trim(), start_at: start, end_at: end, all_day: allDay, subject_id: subjectId, description, location,
      ...(target.kind === "new" ? { calendar_id: calendarId } : {}),
    };
    const changed: EventPatch = {};
    if (target.kind === "edit") {
      if (values.title !== (src.title ?? "").trim()) changed.title = values.title;
      if (allDay !== src.all_day) Object.assign(changed, { all_day: allDay, start_at: start, end_at: end });
      else {
        if (start !== initial.start) changed.start_at = start;
        if (end !== initial.end) changed.end_at = end;
      }
      if (subjectId !== (src.subject_id ?? null)) changed.subject_id = subjectId;
      if (description !== (src.description ?? "")) changed.description = description;
      if (location !== (src.location ?? "")) changed.location = location;
    }
    onSave(target, values, changed);
  };

  return (
    <form className={s.form} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Field label="Title">
        <Input autoFocus placeholder="New event" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>

      <div className={s.inlineToggle}>
        <Checkbox checked={allDay} onChange={setAllDay} label="All day" />
        <span onClick={() => setAllDay(!allDay)}>All day</span>
      </div>

      <div className={s.when}>
        <div className={s.whenCol}>
          <span className={s.fieldLabel}>Starts</span>
          <Input type="date" value={startDate} onChange={(e) => {
            const v = e.target.value; if (!v) return;
            // Keep the duration when the start day moves. Count calendar days, not ms, so a DST switch can't land a day early.
            const days = differenceInCalendarDays(parseISO(v), parseISO(startDate));
            setStartDate(v);
            setEndDate(toDateKey(addDays(parseISO(endDate), days)));
          }} />
          {!allDay && <TimeWheel value={startTime} minuteStep={5} label="Start time" onChange={(t) => {
            const dur = end - start;
            setStartTime(t);
            const ns = combine(startDate, t) + Math.max(dur, 15 * MIN_MS);
            setEndDate(toDateKey(new Date(ns)));
            setEndTime(toTV(ns));
          }} />}
        </div>
        <div className={s.whenCol}>
          <span className={s.fieldLabel}>Ends</span>
          <Input type="date" value={endDate} min={startDate} onChange={(e) => e.target.value && setEndDate(e.target.value)} />
          {!allDay && <TimeWheel value={endTime} minuteStep={5} label="End time" onChange={setEndTime} />}
        </div>
      </div>
      {badRange && <p className={s.error}>The end must be after the start.</p>}

      {target.kind === "new" && calendars.length > 1 && (
        <Field label="Calendar">
          <CalendarPicker choices={calendars} value={calendarId} onChange={setCalendarId} />
        </Field>
      )}
      {remoteCal && (
        <Field label="Calendar">
          <div className={s.calStatic}>
            <ColorDot color={remoteCal.color} />
            <span className={s.ellipsis}>{remoteCal.name}</span>
            <span className={s.pickerGroupHint}>{accountById[remoteCal.account_id]?.email ?? ""}</span>
          </div>
        </Field>
      )}
      {readOnly && (
        <p className={s.readOnlyNote}><Lock size={13} /> Read-only calendar</p>
      )}

      <Field label="Subject">
        <SubjectPicker subjects={subjects} value={subjectId} onChange={setSubjectId} />
      </Field>
      <Field label="Location">
        <Input value={location} placeholder="Add a place" onChange={(e) => setLocation(e.target.value)} />
      </Field>
      <Field label="Description">
        <TextArea value={description} placeholder="Notes" rows={3} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      {src.todo_id && (
        <Field label="Linked task">
          <Chip color={todo && todo.subject_id ? subjects.find((x) => x.id === todo.subject_id)?.color : undefined}>
            <ListChecks size={12} />{todo ? todo.title : "Task removed"}{todo?.done ? " · done" : ""}
          </Chip>
        </Field>
      )}

      <div className={cx(s.formFooter)}>
        {target.kind === "edit" && !readOnly && (
          <Button variant="outline" size="sm" onClick={() => onDelete(target.event)}>Delete</Button>
        )}
        <span className={s.grow} />
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={invalid}>Save</Button>
      </div>
    </form>
  );
}
