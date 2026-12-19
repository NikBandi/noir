import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { spring, useReduceMotion } from "../../lib/motion";
import { Check, Keyboard, ListOrdered, Lock, Maximize2, Minimize2, Pause, Play, SkipForward, Square, Timer, X } from "lucide-react";
import { Button, EmptyState, IconButton, Input, Modal, Page, cx } from "../../components/ui";
import { HoldButton, RubberSegment, WarmTooltip, WheelPicker } from "../../components/reactbits";
import { db } from "../../lib/db";
import { PHASE_LABEL, formatClock, onFocusPhaseComplete, useFocus, type BlockerMode, type FocusPhase } from "./FocusContext";
import { useBlockerState } from "./blocker";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isLockInViewOpen, setAutoFullscreen, setLockInView, useAutoFullscreen, useLockInView, zoomOrigin, type Origin } from "./autoFullscreen";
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
  const [pickTodo, setPickTodo] = useState(false);
  const active = f.status !== "idle";

  useEffect(() => { f.refreshStats(); }, []); // stats may be stale after midnight / other screens

  return (
    <Page
      title="Focus"
      subtitle={f.locked ? <span className={s.lockNote}><Lock size={12} /> Strict session — blocker locked</span> : "Lock in on one thing."}
      actions={<FocusHeaderActions />}
    >
      <div className={s.stage}>
        <div inert={active} className={cx(s.segWrap, active && s.disabled)} title={active ? "Stop the session to switch" : undefined}>
          <RubberSegment label="Phase" options={PHASE_OPTIONS} value={f.phase} onChange={(p) => !active && f.setPhase(p)} />
        </div>

        <TimerDisplay editable />
        <SessionDots />
        <Controls />

        <button type="button" className={s.todoChip} onClick={() => setPickTodo(true)}>
          <span className={s.todoLabel}>{f.phase === "focus" ? "Working on" : "Up next"}</span>
          <span className={cx(s.todoTitle, !f.todoTitle && s.todoEmpty)}>{f.todoTitle ?? "Choose a todo…"}</span>
        </button>

        <BlockingIndicator />
      </div>


      <TodoPicker open={pickTodo} onClose={() => setPickTodo(false)} />
    </Page>
  );
}

/** Header row: today's stats · blocker mode · auto full screen toggle · full screen. */
function FocusHeaderActions() {
  const f = useFocus();
  const autoFull = useAutoFullscreen();
  const hint = f.blockerMode === "strict" ? "Strict: ending early takes a 3-second hold" : f.blockerMode === "soft" ? "Soft: can be turned off any time" : "No blocking";
  return (
    <div className={s.headerActions}>
      <div className={s.headerStats}>
        <Stat value={f.stats.sessions} label={f.stats.sessions === 1 ? "session" : "sessions"} />
        <span className={s.statDivider} />
        <Stat value={f.stats.minutes} label="min" />
      </div>
      <div className={s.headerBlocker} title={hint}>
        <span className={s.blockerLabel}>Blocker {f.locked && <Lock size={11} aria-label="locked" />}</span>
        <div inert={f.locked} className={cx(s.segWrap, f.locked && s.disabled)}>
          <RubberSegment size="sm" label="Blocker mode" options={BLOCKER_OPTIONS} value={f.blockerMode} onChange={f.setBlockerMode} />
        </div>
      </div>
      <WarmTooltip side="bottom" content={autoFull ? "Auto full screen: on — starting or resuming focus zooms in" : "Auto full screen: off"}>
        <button type="button" className={cx(s.autoToggle, autoFull && s.autoOn)} aria-pressed={autoFull}
          onClick={() => setAutoFullscreen(!autoFull)}>
          <Maximize2 size={13} /> Auto
        </button>
      </WarmTooltip>
      <Button variant="ghost" onClick={() => setLockInView(true)}><Maximize2 size={15} /> Full screen</Button>
    </div>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return <div className={s.stat}><span className={cx(s.statValue, "mono")}>{value}</span><span className={s.statLabel}>{label}</span></div>;
}

function TimerDisplay({ editable: canEdit, big }: { editable?: boolean; big?: boolean }) {
  const f = useFocus();
  const reduce = useReduceMotion();
  const [editing, setEditing] = useState(false);
  const progress = f.plannedMs > 0 ? 1 - f.remainingMs / f.plannedMs : 0;
  const editable = f.status === "idle" && !!canEdit;
  const clock = formatClock(f.remainingMs);
  const phaseName = PHASE_LABEL[f.phase].toLowerCase();
  useEffect(() => { if (!editable) setEditing(false); }, [editable]);
  useEffect(() => { setEditing(false); }, [f.phase]);
  const justDone = useJustCompleted();
  const caption = justDone ? (justDone === "focus" ? "Session complete" : "Break's over")
    : f.status === "paused" ? "Paused" : PHASE_LABEL[f.phase];
  return (
    <div className={s.timerWrap}>
      {editable && editing ? (
        <DurationEditor key={f.phase} phase={f.phase} current={f.durations[f.phase]}
          onDone={(minutes) => {
            setEditing(false);
            if (minutes !== null && minutes !== f.durations[f.phase]) f.setPhaseMinutes(f.phase, minutes);
          }} />
      ) : editable ? (
        <button type="button" className={cx(s.timer, s.timerEditable, big && s.timerBig, "mono")}
          onClick={() => setEditing(true)}
          aria-label={`${clock}. Set ${phaseName} length`} title="Click to set time">
          <RollingClock value={clock} />
        </button>
      ) : (
        <div className={cx(s.timer, big && s.timerBig, f.status === "paused" && s.timerPaused, "mono")} role="timer" aria-live="off" aria-label={clock}><RollingClock value={clock} /></div>
      )}
      <div className={s.track} aria-hidden>
        <div className={cx(s.fill, reduce && s.noAnim)} style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} />
      </div>
      <div className={s.captionRow}>
        {f.status === "running" && !justDone && <span className={s.breath} aria-hidden />}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={caption} className={cx(s.phaseCaption, justDone && s.captionDone)}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: justDone ? 0.24 : 0.15, ease: "easeOut" }}>
            {caption}
          </motion.div>
        </AnimatePresence>
        {editable && !editing && (
          <button type="button" className={s.setTimeBtn} onClick={() => setEditing(true)} aria-label={`Set ${phaseName} length`}>
            <Timer size={12} /> Set time
          </button>
        )}
      </div>
    </div>
  );
}

/** The phase that just ran to its end, for ~4 s after it does (null otherwise). */
function useJustCompleted(): FocusPhase | null {
  const [phase, setPhase] = useState<FocusPhase | null>(null);
  useEffect(() => {
    let t = 0;
    const off = onFocusPhaseComplete((p) => {
      setPhase(p);
      window.clearTimeout(t);
      t = window.setTimeout(() => setPhase(null), 4000);
    });
    return () => { off(); window.clearTimeout(t); };
  }, []);
  return phase;
}

/**
 * Clock digits that roll softly: each character is its own slot, keyed by its value, so only the
 * digits that change move (a small vertical slide + fade). Reduced motion keeps just the fade.
 */
function RollingClock({ value }: { value: string }) {
  const reduce = useReduceMotion();
  return (
    <span className={s.roll} aria-hidden>
      {value.split("").map((ch, i) => (
        <span key={`${value.length}-${i}`} className={s.rollSlot}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={ch} className={s.rollChar}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
              transition={reduce ? { duration: 0.15 } : spring.snappy}>
              {ch}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </span>
  );
}

/**
 * Inline length editor that replaces the big digits. The wheel is the default control
 * (scroll / drag / arrows, Enter or Done applies, Esc cancels); "Type" swaps it for a
 * number field (Enter applies, Esc returns to the wheel).
 */
function DurationEditor({ phase, current, onDone }: { phase: FocusPhase; current: number; onDone: (minutes: number | null) => void }) {
  const reduce = useReduceMotion();
  const [value, setValue] = useState(current);
  const [typed, setTyped] = useState<string | null>(null);
  const wheelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const label = `${PHASE_LABEL[phase]} length in minutes`;

  const items = useMemo(
    () => Array.from(new Set([...CHOICES[phase], current, value])).sort((a, b) => a - b),
    [phase, current, value],
  );

  // Focus the wheel whenever it is shown, the input when typing.
  useEffect(() => {
    if (typed === null) wheelRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus({ preventScroll: true });
    else { inputRef.current?.focus(); inputRef.current?.select(); }
  }, [typed === null]);

  const finish = (minutes: number | null) => {
    if (done.current) return;
    done.current = true;
    onDone(minutes);
  };

  const n = typed === null ? NaN : parseInt(typed, 10);
  const typedValid = Number.isFinite(n) && n >= MIN_MINUTES && n <= MAX_MINUTES;
  const typedInvalid = typed !== null && typed !== "" && !typedValid;

  const onWheelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return; // let buttons handle their own Enter
    if (e.key === "Enter") { e.preventDefault(); finish(value); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); }
  };
  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); if (typedValid) finish(n); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTyped(null); }
  };

  return (
    <motion.div className={s.editor} role="group" aria-label={`Set ${PHASE_LABEL[phase].toLowerCase()} length`}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }}
      transition={spring.snappy}>
      {typed === null ? (
        <div className={s.editorBody} onKeyDown={onWheelKeyDown}>
          <div ref={wheelRef}>
            <WheelPicker items={items} value={value} onChange={setValue} suffix="min" size="lg" label={label} />
          </div>
          <div className={s.editorActions}>
            <WarmTooltip content="Type a custom time">
              <button type="button" className={s.typeBtn} onClick={() => setTyped(String(value))} aria-label="Type a custom time">
                <Keyboard size={14} /> Type
              </button>
            </WarmTooltip>
            <span className={s.editorSpacer} />
            <button type="button" className={s.editorBtn} onClick={() => finish(null)}>Cancel</button>
            <button type="button" className={cx(s.editorBtn, s.editorBtnPrimary)} onClick={() => finish(value)}>
              <Check size={14} /> Done
            </button>
          </div>
          <span className={s.editorHint}>Scroll or use arrows · Enter to set · Esc to cancel</span>
        </div>
      ) : (
        <form className={s.editorBody} onSubmit={(e) => { e.preventDefault(); if (typedValid) finish(n); }}>
          <div className={cx(s.timer, s.timerEditing, "mono")}>
            <input ref={inputRef} className={s.minutesInput} value={typed} inputMode="numeric" maxLength={3}
              aria-label={`${label} (${MIN_MINUTES}–${MAX_MINUTES})`} aria-invalid={typedInvalid || undefined}
              aria-describedby="focus-minutes-hint" style={{ width: `${Math.max(2, typed.length)}ch` }}
              onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 3))} onKeyDown={onInputKeyDown} />
            <span className={s.minutesUnit} aria-hidden>min</span>
          </div>
          <div className={s.editorActions}>
            <button type="button" className={s.typeBtn} onClick={() => setTyped(null)}>
              <ListOrdered size={14} /> Wheel
            </button>
            <span className={s.editorSpacer} />
            <button type="button" className={s.editorBtn} onClick={() => finish(null)}>Cancel</button>
            <button type="submit" className={cx(s.editorBtn, s.editorBtnPrimary)} disabled={!typedValid}>
              <Check size={14} /> Done
            </button>
          </div>
          <span id="focus-minutes-hint" className={cx(s.editorHint, typedInvalid && s.editorHintError)}>
            {typedInvalid ? `${MIN_MINUTES}–${MAX_MINUTES} minutes` : "Enter to set · Esc for the wheel"}
          </span>
        </form>
      )}
    </motion.div>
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
        <HoldButton duration={3000} variant="outline" size={size} onComplete={f.stop} label="Hold for 3 seconds to end the session early">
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
          <EmptyState title={todos.length ? "No matches" : "All clear"}>{todos.length ? "Try another search." : "Nothing on your list. Enjoy the quiet."}</EmptyState>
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

/**
 * The immersive lock-in view. Opening "zooms" out of the button that started it: a clip-path grows from that
 * button's rect to the whole window (spring, no bounce) while the OS window goes full screen underneath, so
 * the resize is hidden inside the motion; the timer then rises in. Closing reverses it back into a small
 * pill. No scale transforms (they shimmer text) — the zoom is the clip, the content only fades/rises.
 */
function FullScreen({ open, onClose }: { open: boolean; onClose: () => void }) {
  const f = useFocus();
  const reduce = useReduceMotion();
  const [origin, setOrigin] = useState<Origin | null>(null);
  // Content waits until the window is full screen, so the taskbar vanishes over a plain, still background
  // (reads as the screen extending) instead of while the timer is moving.
  const [ready, setReady] = useState(false);
  // "Asleep": while running, everything but the timer fades out after a few still seconds; any pointer
  // movement or key wakes it. Paused sessions stay awake (you're about to act).
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    if (!open || f.status !== "running") { setAsleep(false); return; }
    let t = window.setTimeout(() => setAsleep(true), 2500);
    const wake = () => { setAsleep(false); window.clearTimeout(t); t = window.setTimeout(() => setAsleep(true), 2500); };
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [open, f.status]);
  useEffect(() => { if (open) setOrigin(zoomOrigin()); else setReady(false); }, [open]);
  const goFull = () => {
    // Read the live store, not `open`: AnimatePresence keeps the exiting element with its last props
    // (open = true), so its exit-complete callback would otherwise put the window back in full screen.
    if (!isLockInViewOpen()) return;
    const w = getCurrentWindow();
    let done = false;
    const finish = () => { if (!done) { done = true; setReady(true); } };
    void w.setFullscreen(true).then(() => window.setTimeout(finish, 120)).catch(finish);
    window.setTimeout(finish, 400); // never leave the view empty
  };
  const o = origin ?? zoomOrigin();
  // Plain px on every side so motion can interpolate the two inset() strings value-by-value.
  const right = Math.max(0, innerWidth - (o.x + o.w)), bottom = Math.max(0, innerHeight - (o.y + o.h));
  const from = `inset(${o.y}px ${right}px ${bottom}px ${o.x}px round ${o.r}px)`;
  const full = "inset(0px 0px 0px 0px round 0px)";
  return (
    <AnimatePresence>
      {open && (
        <motion.div className={cx(s.overlay, asleep && s.asleep)} role="dialog" aria-modal="true" aria-label="Lock-in view"
          initial={reduce ? { opacity: 0 } : { clipPath: from }}
          animate={reduce ? { opacity: 1 } : { clipPath: full }}
          exit={reduce ? { opacity: 0 } : { clipPath: from, transition: { type: "spring", visualDuration: 0.38, bounce: 0, delay: 0.12 } }}
          transition={reduce ? { duration: 0.15 } : { type: "spring", visualDuration: 0.55, bounce: 0 }}
          onAnimationComplete={() => goFull()}>
          <IconButton className={s.overlayClose} label="Exit full screen (Esc)" onClick={onClose}><Minimize2 size={16} /></IconButton>
          {f.locked && <div className={s.overlayLock}><Lock size={12} /> Strict</div>}
          <motion.div className={s.overlayInner}
            initial={reduce ? false : { opacity: 0, y: 14, filter: "blur(6px)" }}
            animate={ready || reduce ? { opacity: 1, y: 0, filter: "blur(0px)", transition: reduce ? { duration: 0 } : { ...spring.default, visualDuration: 0.5 } } : undefined}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: "blur(4px)", transition: { duration: 0.16 } }}>
            <div className={s.overlayTop}>{f.todoTitle && <div className={s.overlayTodo}>{f.todoTitle}</div>}</div>
            <TimerDisplay big />
            <div className={s.overlayBottom}><SessionDots /><Controls large /></div>
          </motion.div>
          <span className={s.overlayHint}><X size={11} /> Esc to exit · Space to pause</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Live "blocking active" line under the blocker mode while a session is blocking. */
function BlockingIndicator() {
  const b = useBlockerState();
  if (b.problem) return <span className={s.blockerHint} role="alert">⚠ Blocker: {b.problem}</span>;
  if (b.mode === "off" || !b.status) return null;
  const { sitesActive, appsActive, helperInstalled } = b.status;
  return (
    <span className={s.blockerHint} role="status">
      ● Blocking {sitesActive.length} site{sitesActive.length === 1 ? "" : "s"} · {appsActive.length} app{appsActive.length === 1 ? "" : "s"}
      {!helperInstalled && " (install the blocker helper in Settings to block sites)"}
    </span>
  );
}

/**
 * App-level host for the lock-in view (mounted once in App.tsx, so Lock in from the sidebar or Today works
 * too). "Full screen during focus" opens it when a focus phase starts running and closes it when the
 * session ends; it also takes the OS window full screen while open. Esc exits, except in Strict.
 */
export function LockInHost() {
  const f = useFocus();
  const open = useLockInView();
  const autoFull = useAutoFullscreen();
  const prevStatus = useRef(f.status);
  const prevPhase = useRef(f.phase);
  useEffect(() => {
    const was = prevStatus.current;
    prevStatus.current = f.status;
    // Auto full screen: starting OR resuming a focus phase zooms in. Esc opts out until the next start/resume.
    if (autoFull && was !== "running" && f.status === "running" && f.phase === "focus") setLockInView(true);
    if (was !== "idle" && f.status === "idle") setLockInView(false);
    // Breaks happen in the normal window: a focus phase ending closes the view; the next focus reopens it.
    if (f.phase !== "focus") setLockInView(false);
    else if (autoFull && f.status === "running" && prevPhase.current !== "focus") setLockInView(true);
    prevPhase.current = f.phase;
  }, [f.status, f.phase, autoFull]);

  useEffect(() => {
    if (!open) return;
    const w = getCurrentWindow();
    // Esc always leaves the view (even in Strict: Strict locks the blocker, not the window).
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLockInView(false); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); void w.setFullscreen(false).catch(() => {}); };
  }, [open]);

  // Space pauses / resumes a session (anywhere a text field or button isn't focused).
  useEffect(() => {
    const onSpace = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, button, [contenteditable], [role=button], [role=slider]")) return;
      if (f.status === "running") { e.preventDefault(); f.pause(); }
      else if (f.status === "paused") { e.preventDefault(); f.resume(); }
    };
    window.addEventListener("keydown", onSpace);
    return () => window.removeEventListener("keydown", onSpace);
  }, [f.status, f.pause, f.resume]);

  return <FullScreen open={open} onClose={() => setLockInView(false)} />;
}
