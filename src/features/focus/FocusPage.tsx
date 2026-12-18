import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ListOrdered, Lock, Maximize2, Minimize2, Pause, Play, SkipForward, Square, X } from "lucide-react";
import { Button, EmptyState, IconButton, Input, Modal, Page, cx } from "../../components/ui";
import { HoldButton, RubberSegment, WheelPicker } from "../../components/reactbits";
import { db } from "../../lib/db";
import { PHASE_LABEL, formatClock, useFocus, type BlockerMode, type FocusPhase } from "./FocusContext";
import s from "./Focus.module.css";

const PHASE_OPTIONS: { value: FocusPhase; label: string }[] = [
  { value: "focus", label: "Focus" },
  { value: "short", label: "Short break" },
  { value: "long", label: "Long break" },
];
const BLOCKER_OPTIONS: { value: BlockerMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "soft", label: "Soft" },
  { value: "strict", label: "Strict" },
];
const MINUTE_CHOICES = [5, 10, 15, 20, 25, 30, 45, 50, 60, 90];
/** Breaks pick in 5-minute steps: 5, 10, … 60. */
const BREAK_CHOICES = Array.from({ length: 12 }, (_, i) => (i + 1) * 5);
const CHOICES: Record<FocusPhase, number[]> = { focus: MINUTE_CHOICES, short: BREAK_CHOICES, long: BREAK_CHOICES };
const MIN_MINUTES = 1;
const MAX_MINUTES = 180;

export function FocusPage() {
  const f = useFocus();
  const [fullscreen, setFullscreen] = useState(false);
  const [pickTodo, setPickTodo] = useState(false);
  const [editMinutes, setEditMinutes] = useState(false);
  const active = f.status !== "idle";

  useEffect(() => { f.refreshStats(); }, []); // stats may be stale after midnight / other screens

  // Esc leaves full screen, unless a strict session is running.
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !f.locked) setFullscreen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen, f.locked]);

  return (
    <Page
      title="Focus"
      subtitle={f.locked ? <span className={s.lockNote}><Lock size={12} /> Strict session — blocker locked</span> : "Lock in on one thing."}
      actions={<Button variant="ghost" onClick={() => setFullscreen(true)}><Maximize2 size={15} /> Full screen</Button>}
    >
      <div className={s.stage}>
        <div inert={active} className={cx(s.segWrap, active && s.disabled)} title={active ? "Stop the session to switch" : undefined}>
          <RubberSegment label="Phase" options={PHASE_OPTIONS} value={f.phase} onChange={(p) => !active && f.setPhase(p)} />
        </div>

        <TimerDisplay editable onPresets={() => setEditMinutes(true)} />
        <SessionDots />
        <Controls />

        <button type="button" className={s.todoChip} onClick={() => setPickTodo(true)}>
          <span className={s.todoLabel}>{f.phase === "focus" ? "Working on" : "Up next"}</span>
          <span className={cx(s.todoTitle, !f.todoTitle && s.todoEmpty)}>{f.todoTitle ?? "Choose a todo…"}</span>
        </button>

        <div className={s.blocker}>
          <span className={s.blockerLabel}>Blocker {f.locked && <Lock size={11} aria-label="locked" />}</span>
          <div inert={f.locked} className={cx(s.segWrap, f.locked && s.disabled)}>
            <RubberSegment size="sm" label="Blocker mode" options={BLOCKER_OPTIONS} value={f.blockerMode} onChange={f.setBlockerMode} />
          </div>
          <span className={s.blockerHint}>
            {f.blockerMode === "strict" ? "Ending early takes a 5-second hold." : f.blockerMode === "soft" ? "Can be turned off any time." : "No blocking."}
          </span>
        </div>
      </div>

      <footer className={s.stats}>
        <Stat value={f.stats.sessions} label={f.stats.sessions === 1 ? "session today" : "sessions today"} />
        <span className={s.statDivider} />
        <Stat value={f.stats.minutes} label="minutes focused" />
      </footer>

      <TodoPicker open={pickTodo} onClose={() => setPickTodo(false)} />
      <DurationModal open={editMinutes} onClose={() => setEditMinutes(false)} />
      <FullScreen open={fullscreen} onClose={() => setFullscreen(false)} />
    </Page>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return <div className={s.stat}><span className={cx(s.statValue, "mono")}>{value}</span><span className={s.statLabel}>{label}</span></div>;
}

function TimerDisplay({ editable: canEdit, onPresets, big }: { editable?: boolean; onPresets?: () => void; big?: boolean }) {
  const f = useFocus();
  const reduce = useReducedMotion();
  const [draft, setDraft] = useState<string | null>(null);
  const progress = f.plannedMs > 0 ? 1 - f.remainingMs / f.plannedMs : 0;
  const editable = f.status === "idle" && !!canEdit;
  const clock = formatClock(f.remainingMs);
  const phaseName = PHASE_LABEL[f.phase].toLowerCase();
  useEffect(() => { if (!editable) setDraft(null); }, [editable]);
  return (
    <div className={s.timerWrap}>
      {editable && draft !== null ? (
        <MinutesEditor big={big} value={draft} onChange={setDraft} label={`${PHASE_LABEL[f.phase]} length in minutes`}
          onDone={(minutes) => {
            setDraft(null);
            if (minutes !== null && minutes !== f.durations[f.phase]) f.setPhaseMinutes(f.phase, minutes);
          }} />
      ) : editable ? (
        <button type="button" className={cx(s.timer, s.timerEditable, big && s.timerBig, "mono")}
          onClick={() => setDraft(String(f.durations[f.phase]))}
          aria-label={`${clock}. Type a custom ${phaseName} length`} title="Click to type minutes">
          {clock}
        </button>
      ) : (
        <div className={cx(s.timer, big && s.timerBig, f.status === "paused" && s.timerPaused, "mono")} role="timer" aria-live="off">{clock}</div>
      )}
      <div className={s.track} aria-hidden>
        <div className={cx(s.fill, reduce && s.noAnim)} style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} />
      </div>
      <div className={s.captionRow}>
        <div className={s.phaseCaption}>{f.status === "paused" ? "Paused" : PHASE_LABEL[f.phase]}</div>
        {editable && onPresets && (
          <button type="button" className={s.presetsBtn} onClick={onPresets} aria-label={`Pick a ${phaseName} length from presets`}>
            <ListOrdered size={12} /> Presets
          </button>
        )}
      </div>
    </div>
  );
}

/** Inline minutes field that replaces the big digits: Enter (or blur) applies, Esc cancels. */
function MinutesEditor({ value, onChange, onDone, label, big }: {
  value: string; onChange: (v: string) => void; onDone: (minutes: number | null) => void; label: string; big?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (apply: boolean) => {
    if (done.current) return;
    done.current = true;
    const n = parseInt(value, 10);
    onDone(apply && Number.isFinite(n) && n >= MIN_MINUTES ? Math.min(MAX_MINUTES, n) : null);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
  };
  const n = parseInt(value, 10);
  const invalid = value !== "" && (!Number.isFinite(n) || n < MIN_MINUTES || n > MAX_MINUTES);
  return (
    <div className={cx(s.timer, s.timerEditing, big && s.timerBig, "mono")}>
      <input ref={ref} className={s.minutesInput} value={value} inputMode="numeric" maxLength={3} aria-label={label}
        aria-invalid={invalid || undefined} aria-describedby="focus-minutes-hint"
        style={{ width: `${Math.max(2, value.length)}ch` }}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 3))}
        onKeyDown={onKeyDown} onBlur={() => finish(true)} />
      <span aria-hidden>:00</span>
      <span id="focus-minutes-hint" className={s.minutesHint}>
        {invalid ? `${MIN_MINUTES}–${MAX_MINUTES} minutes` : "Enter to set · Esc to cancel"}
      </span>
    </div>
  );
}

function SessionDots() {
  const { cycle, longEvery } = useFocus();
  const filled = Math.min(cycle, longEvery);
  return (
    <div className={s.dots} aria-label={`${filled} of ${longEvery} sessions before a long break`} role="img">
      {Array.from({ length: longEvery }, (_, i) => <span key={i} className={cx(s.dot, i < filled && s.dotOn)} />)}
    </div>
  );
}

function Controls({ large }: { large?: boolean }) {
  const f = useFocus();
  const size = large ? "lg" : "md";
  if (f.status === "idle") {
    return (
      <div className={s.controls}>
        <Button variant="primary" size="lg" className={s.primaryBtn} onClick={() => f.start()}>
          <Play size={16} /> Start {f.phase === "focus" ? "focus" : "break"}
        </Button>
        <IconButton label="Skip to next phase" onClick={f.skip}><SkipForward size={16} /></IconButton>
      </div>
    );
  }
  return (
    <div className={s.controls}>
      {f.status === "running"
        ? <Button variant="primary" size="lg" className={s.primaryBtn} onClick={f.pause}><Pause size={16} /> Pause</Button>
        : <Button variant="primary" size="lg" className={s.primaryBtn} onClick={f.resume}><Play size={16} /> Resume</Button>}
      {f.locked ? (
        <HoldButton duration={5000} variant="outline" size={size} onComplete={f.stop} label="Hold for 5 seconds to end the session early">
          <Square size={14} /> Hold to end
        </HoldButton>
      ) : (
        <>
          <Button variant="outline" size={large ? "lg" : "md"} onClick={f.stop}><Square size={14} /> Stop</Button>
          <IconButton label={f.phase === "focus" ? "Skip to break" : "Skip break"} onClick={f.skip}><SkipForward size={16} /></IconButton>
        </>
      )}
    </div>
  );
}

function DurationModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const f = useFocus();
  const current = f.durations[f.phase];
  const [value, setValue] = useState(current);
  useEffect(() => { if (open) setValue(current); }, [open, current]);
  const choices = CHOICES[f.phase];
  const items = useMemo(() => Array.from(new Set([...choices, current])).sort((a, b) => a - b), [choices, current]);
  return (
    <Modal open={open} onClose={onClose} title={`${PHASE_LABEL[f.phase]} length`}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={() => { f.setPhaseMinutes(f.phase, value); onClose(); }}>Set</Button>
      </>}>
      <div className={s.wheelCenter}>
        <WheelPicker items={items} value={value} onChange={setValue} suffix="min" size="lg" />
      </div>
    </Modal>
  );
}

interface TodoOption { id: string; title: string; due_date: string | null }

function TodoPicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const f = useFocus();
  const [todos, setTodos] = useState<TodoOption[] | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!open) return;
    setQ("");
    let cancelled = false;
    (async () => {
      const rows = await (await db()).select<TodoOption[]>(
        `SELECT id, title, due_date FROM todos
         WHERE deleted_at IS NULL AND done = 0
         ORDER BY (due_date IS NULL), due_date, sort_order, created_at LIMIT 300`,
      );
      if (!cancelled) setTodos(rows);
    })().catch((e) => { console.error(e); if (!cancelled) setTodos([]); });
    return () => { cancelled = true; };
  }, [open]);

  const shown = (todos ?? []).filter((t) => t.title.toLowerCase().includes(q.trim().toLowerCase()));
  const choose = (id: string | null) => { f.setTodo(id); onClose(); };

  return (
    <Modal open={open} onClose={onClose} title="Lock in on…"
      footer={<>
        {f.todoId && <Button variant="ghost" onClick={() => choose(null)}>Clear</Button>}
        <Button variant="outline" onClick={onClose}>Close</Button>
      </>}>
      <Input autoFocus placeholder="Search todos" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className={s.pickList} role="listbox" aria-label="Todos">
        {todos === null ? null : shown.length === 0 ? (
          <EmptyState title={todos.length ? "No matches" : "Nothing to do"}>{todos.length ? "Try another search." : "Add a todo first."}</EmptyState>
        ) : shown.map((t) => (
          <button key={t.id} type="button" role="option" aria-selected={t.id === f.todoId}
            className={cx(s.pickItem, t.id === f.todoId && s.pickItemOn)} onClick={() => choose(t.id)}>
            <span className={s.pickTitle}>{t.title}</span>
            {t.due_date && <span className={s.pickDue}>{t.due_date}</span>}
          </button>
        ))}
      </div>
    </Modal>
  );
}

function FullScreen({ open, onClose }: { open: boolean; onClose: () => void }) {
  const f = useFocus();
  const reduce = useReducedMotion();
  return (
    <AnimatePresence>
      {open && (
        <motion.div className={s.overlay} role="dialog" aria-modal="true" aria-label="Lock-in view"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.25 }}>
          {!f.locked && (
            <IconButton className={s.overlayClose} label="Exit full screen (Esc)" onClick={onClose}><Minimize2 size={16} /></IconButton>
          )}
          {f.locked && <div className={s.overlayLock}><Lock size={12} /> Strict</div>}
          <motion.div className={s.overlayInner}
            initial={reduce ? false : { scale: 0.97, y: 8 }} animate={{ scale: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 260, damping: 26 }}>
            {f.todoTitle && <div className={s.overlayTodo}>{f.todoTitle}</div>}
            <TimerDisplay big />
            <SessionDots />
            <Controls large />
          </motion.div>
          {!f.locked && <span className={s.overlayHint}><X size={11} /> Esc to exit</span>}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
