/**
 * Focus hero. Idle: big Lock in button, a task picker, today's stats and a 7-day bar chart.
 * Active: live timer with phase progress, linked task, pause/resume/stop and the cycle dots.
 */
import { CardBody, CardToggle, cardClick, useCardOpen } from "./collapse";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { format } from "date-fns";
import { ArrowUpRight, ChevronDown, Coffee, Pause, Play, Search, Square, Target, X } from "lucide-react";
import { ColorDot, cx } from "../../components/ui";
import { HoldButton, WarmTooltip } from "../../components/reactbits";
import { useNav } from "../../app/nav";
import { PHASE_LABEL, formatClock, useFocus } from "../focus/FocusContext";
import type { Todo } from "../todos/repo";
import type { TaskData } from "../todos/useTaskData";
import { toDateKey } from "../../lib/dates";
import { formatMinutes, useFocusWeek, useNow } from "./data";
import s from "./Today.module.css";

export function FocusHero({ data, candidates, style }: { data: TaskData; candidates: Todo[]; style?: CSSProperties }) {
  const open_focus = useCardOpen("focus");
  const f = useFocus();
  const { go } = useNav();
  const today = toDateKey(useNow(60_000));
  useEffect(() => { f.refreshStats(); }, [today]); // eslint-disable-line react-hooks/exhaustive-deps -- and again at midnight
  const week = useFocusWeek(`${f.stats.sessions}:${f.stats.minutes}`, today);
  const active = f.status !== "idle";

  return (
    <section data-collapsed={!open_focus[0] || undefined} onClick={(e) => cardClick(e, open_focus)} className={cx(s.card, s.focusCard, active && s.focusActive, s.enter)} style={style} aria-label="Focus">
      <div className={s.cardHead} data-card-head>
        <CardToggle isOpen={open_focus[0]} onToggle={open_focus[1]}><Target size={13} aria-hidden /> Focus</CardToggle>
        <div className={s.headTools}>
          <CycleDots />
          <button type="button" className={s.linkBtn} onClick={() => go("focus")}>Open <ArrowUpRight size={12} /></button>
        </div>
      </div>
      <CardBody id="focus" open={open_focus[0]}>
        {active ? <Running /> : <Idle data={data} candidates={candidates} />}
        <div className={s.focusFoot}>
          <div className={s.statsRow}>
            <Stat value={String(f.stats.sessions)} label={f.stats.sessions === 1 ? "session" : "sessions"} />
            <Stat value={formatMinutes(f.stats.minutes)} label="focused today" />
            <Stat value={formatMinutes(Math.round(week.reduce((a, d) => a + d.minutes, 0) / 7))} label="daily avg (7d)" />
          </div>
          <WeekBars days={week} />
        </div>
      </CardBody>
    </section>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className={s.stat}>
      <span className={cx(s.statValue, "mono")}>{value}</span>
      <span className={s.statLabel}>{label}</span>
    </div>
  );
}

function CycleDots() {
  const { cycle, longEvery, phase } = useFocus();
  const filled = Math.min(cycle, longEvery);
  const left = Math.max(0, longEvery - filled);
  const tip = phase === "long" ? "Long break now. The cycle restarts after it."
    : left === 0 ? "Long break is next."
    : `Sessions until long break: ${left}. Every ${longEvery} focus sessions earn a longer break.`;
  return (
    <WarmTooltip content={tip} size="sm" side="bottom">
      <button type="button" className={s.cycle} aria-label={tip}>
        {Array.from({ length: longEvery }, (_, i) => <span key={i} className={cx(s.cycleDot, i < filled && s.cycleOn)} />)}
      </button>
    </WarmTooltip>
  );
}

function Idle({ data, candidates }: { data: TaskData; candidates: Todo[] }) {
  const f = useFocus();
  const breakNext = f.phase !== "focus";
  return (
    <div className={s.idle}>
      <button type="button" className={s.lockIn} onClick={() => f.lockIn(f.todoId)} aria-keyshortcuts="L">
        <span className={s.lockInMain}>Lock in <kbd className={s.kbdInv}>L</kbd></span>
        <span className={cx(s.lockInSub, "mono")}>{f.durations.focus} min focus · {f.durations.short} min break</span>
      </button>
      <TodoPicker data={data} candidates={candidates} />
      {breakNext && (
        <button type="button" className={s.breakBtn} onClick={() => f.start()}>
          <Coffee size={13} aria-hidden /> {PHASE_LABEL[f.phase]} is due · start it ({f.durations[f.phase]} min)
        </button>
      )}
    </div>
  );
}

function Running() {
  const f = useFocus();
  const pct = f.plannedMs > 0 ? Math.min(1, Math.max(0, 1 - f.remainingMs / f.plannedMs)) : 0;
  const endsAt = f.status === "running" && f.endsAt ? format(f.endsAt, "H:mm") : null;
  return (
    <div className={s.running}>
      <div className={s.runTop}>
        <span className={cx(s.phaseTag, f.status === "paused" && s.phasePaused)}>
          {f.status === "paused" ? "Paused" : PHASE_LABEL[f.phase]}
        </span>
        {endsAt && <span className={cx(s.endsAt, "mono")}>ends {endsAt}</span>}
      </div>
      <div className={cx(s.timer, "mono", f.status === "paused" && s.timerPaused)} role="timer" aria-live="off">
        {formatClock(f.remainingMs)}
      </div>
      <div className={s.progress} aria-hidden><span style={{ transform: `scaleX(${pct})` }} /></div>
      <div className={s.runTask}>
        {f.todoTitle ? <><Target size={13} aria-hidden /> <span>{f.todoTitle}</span></> : <span className={s.mutedText}>No task linked</span>}
      </div>
      <div className={s.runControls}>
        {f.status === "running"
          ? <button type="button" className={s.ctlPrimary} onClick={f.pause}><Pause size={14} /> Pause</button>
          : <button type="button" className={s.ctlPrimary} onClick={f.resume}><Play size={14} /> Resume</button>}
        {f.locked ? (
          <HoldButton duration={3000} variant="outline" size="md" onComplete={f.stop} label="Hold for 3 seconds to end the session early">
            <Square size={13} /> Hold to end
          </HoldButton>
        ) : (
          <button type="button" className={s.ctl} onClick={f.stop}><Square size={13} /> Stop</button>
        )}
      </div>
    </div>
  );
}

/** Bars of focus minutes for the last 7 days; today is solid, other days muted. */
function WeekBars({ days }: { days: { key: string; date: Date; minutes: number }[] }) {
  const max = Math.max(30, ...days.map((d) => d.minutes));
  return (
    <div className={s.bars} role="img" aria-label={`Focus minutes, last 7 days: ${days.map((d) => `${format(d.date, "EEE")} ${d.minutes}`).join(", ")}`}>
      {days.map((d, i) => (
        <div key={d.key} className={cx(s.barCol, i === days.length - 1 && s.barToday)} title={`${format(d.date, "EEE d")} · ${formatMinutes(d.minutes)}`}>
          <div className={s.barTrack}>
            <span className={s.barFill} style={{ height: `${d.minutes ? Math.max(6, (d.minutes / max) * 100) : 0}%`, ["--i" as string]: i }} />
          </div>
          <span className={s.barDay}>{format(d.date, "EEEEE")}</span>
        </div>
      ))}
    </div>
  );
}

/** "On: <task> ▾" button; opens a filterable list of open tasks (today's first). */
function TodoPicker({ data, candidates }: { data: TaskData; candidates: Todo[] }) {
  const f = useFocus();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (needle ? candidates.filter((t) => t.title.toLowerCase().includes(needle)) : candidates).slice(0, 8);
  }, [candidates, q]);

  useEffect(() => {
    if (!open) return;
    setHi(0);
    inputRef.current?.focus();
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const pick = (id: string | null) => { f.setTodo(id); setOpen(false); setQ(""); };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(list.length - 1, h + 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    if (e.key === "Enter" && list[hi]) { e.preventDefault(); pick(list[hi].id); }
  };

  return (
    <div className={s.picker} ref={wrapRef}>
      <button type="button" className={s.pickerBtn} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className={s.pickerOn}>On</span>
        <span className={cx(s.pickerTitle, !f.todoTitle && s.mutedText)}>{f.todoTitle ?? "Anything (no task)"}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {f.todoId && (
        <button type="button" className={s.pickerClear} aria-label="Unlink task" title="Unlink task" onClick={() => pick(null)}><X size={13} /></button>
      )}
      {open && (
        <div className={s.pop} onKeyDown={onKey}>
          <label className={s.popSearch}>
            <Search size={13} aria-hidden />
            <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} placeholder="Find a task…" aria-label="Find a task" />
          </label>
          <ul role="listbox" className={s.popList} aria-label="Tasks">
            {list.length === 0 && <li className={s.popEmpty}>No open tasks match.</li>}
            {list.map((t, i) => {
              const sub = t.subject_id ? data.subjectById[t.subject_id] : undefined;
              return (
                <li key={t.id} role="option" aria-selected={f.todoId === t.id}
                  className={cx(s.popItem, i === hi && s.popHi, f.todoId === t.id && s.popSel)}
                  onPointerEnter={() => setHi(i)} onClick={() => pick(t.id)}>
                  {sub ? <ColorDot color={sub.color} /> : <span className={s.dotBlank} />}
                  <span className={s.popTitle}>{t.title}</span>
                  {t.stage === "doing" && <span className={s.popMeta}>in progress</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
