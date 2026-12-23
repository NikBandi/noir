/**
 * Focus Insights modal: read-only analytics over existing `focus_sessions` rows (zero schema changes).
 * Week (paged Mon..Sun with arrows) / Months / Years drive the summary, chart and subject totals. In Week, a day
 * opens a 24-hour view of that day's focus sessions and breaks. Recent sessions fold away.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, type HTMLMotionProps } from "motion/react";
import { ChevronLeft, ChevronRight, Lock, Shield } from "lucide-react";
import { format } from "date-fns";
import { IconButton, Modal, cx } from "../../components/ui";
import { RubberSegment } from "../../components/reactbits/RubberSegment";
import { dur, ease, useReduceMotion } from "../../lib/motion";
import { db } from "../../lib/db";
import { onFocusPhaseComplete } from "./FocusContext";
import {
  computeInsights, dayTimeline, formatDuration, sessionMinutes, weekLabel,
  type DayBlock, type InsightsRange, type SessionRow,
} from "./insights";
import s from "./FocusInsights.module.css";

async function loadRows(): Promise<SessionRow[]> {
  return (await db()).select<SessionRow[]>(
    `SELECT fs.id, fs.kind, fs.blocker_mode, fs.planned_min, fs.started_at, fs.ended_at, fs.active_ms, fs.completed,
            t.title AS todo_title, subj.name AS subject_name
     FROM focus_sessions fs
     LEFT JOIN todos t ON t.id = fs.todo_id
     LEFT JOIN subjects subj ON subj.id = t.subject_id AND subj.deleted_at IS NULL
     WHERE fs.deleted_at IS NULL AND fs.ended_at IS NOT NULL
       AND fs.started_at >= ?
     ORDER BY fs.started_at DESC`,
    [new Date(new Date().getFullYear() - 5, 0, 1).getTime()],
  );
}

const RANGE_OPTIONS: { value: InsightsRange; label: string }[] = [
  { value: "week", label: "Week" },
  { value: "months", label: "Months" },
  { value: "years", label: "Years" },
];

const HOUR_PX = 28; // 24 h * 28 px = the whole day in view, no scrolling

export function FocusInsightsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<InsightsRange>("week");
  const [weekOffset, setWeekOffset] = useState(0);
  const [day, setDay] = useState<Date | null>(null);
  const [showRecent, setShowRecent] = useState(false);
  const reduce = useReduceMotion();

  useEffect(() => {
    if (!open) { setDay(null); setWeekOffset(0); return; }
    let alive = true;
    const load = () => {
      loadRows()
        .then((r) => { if (alive) { setRows(r); setError(null); } })
        .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    };
    load();
    const off = onFocusPhaseComplete(load);
    return () => { alive = false; off(); };
  }, [open]);

  const focusRows = useMemo(() => rows?.filter((r) => (r.kind ?? "focus") === "focus") ?? null, [rows]);
  const data = useMemo(() => (focusRows ? computeInsights(focusRows, range, new Date(), weekOffset) : null), [focusRows, range, weekOffset]);
  const maxMin = data ? Math.max(15, ...data.buckets.map((b) => b.minutes)) : 15;
  const maxSubjMin = data && data.subjects.length > 0 ? Math.max(1, data.subjects[0].minutes) : 1;
  const completionPct = data && data.spanTotal > 0 ? Math.round((data.spanCompleted / data.spanTotal) * 100) : 0;
  const slide = (dir: number) => (reduce ? { opacity: 0 } : { opacity: 0, x: 16 * dir });
  const swap = reduce ? { duration: dur.quick } : { duration: dur.base, ease: ease.out };
  const isWeek = range === "week";
  // Rows that come and go fold their height (so what's below glides) and fade.
  const fold = {
    initial: { height: 0, opacity: 0 }, animate: { height: "auto", opacity: 1 }, exit: { height: 0, opacity: 0 },
    transition: reduce ? { duration: dur.quick } : { duration: dur.base, ease: ease.out },
  };
  const todayStart = new Date(new Date().setHours(0, 0, 0, 0));

  // Esc inside a day goes back to the week instead of closing the dialog.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && day) { e.preventDefault(); e.stopPropagation(); setDay(null); }
  };
  // While the overview and a day swap, the dialog's own scrollbar may appear for a frame (the two views briefly
  // overlap at different heights): hide it until the swap settles. Scrollbars inside the leaving view are hidden by
  // ViewLayer. WebView2 paints native scrollbars at full opacity inside fading layers, so both would flash.
  const [swapping, setSwapping] = useState(false);
  const isDay = day !== null;
  const firstSwap = useRef(true);
  useEffect(() => {
    if (firstSwap.current) { firstSwap.current = false; return; }
    setSwapping(true);
    const t = window.setTimeout(() => setSwapping(false), dur.base * 1000 + 60);
    return () => window.clearTimeout(t);
  }, [isDay]);
  const stepDay = (n: number) => setDay((d) => (d ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + n) : d));

  return (
    <Modal open={open} onClose={onClose} title="Focus insights" wide>
      <div className={cx(s.root, swapping && s.rootSwapping)} onKeyDown={onKeyDown}>
        {error && <div className={s.empty} role="alert">Couldn't load insights: {error}</div>}
        {!error && !data && <div className={s.empty}>Loading…</div>}
        {!error && data && !data.hasAny && (
          <div className={s.empty}>Complete a focus session to see trends, streaks, and subject totals here.</div>
        )}
        {!error && data && data.hasAny && rows && (
          <AutoHeight reduce={reduce}>
          <AnimatePresence mode="popLayout" initial={false}>
            {day ? (
              <ViewLayer key="day" initial={slide(1)} animate={{ opacity: 1, x: 0 }} exit={slide(1)} transition={swap}>
                <DayView day={day} rows={rows} reduce={reduce} canNext={day.getTime() < todayStart.getTime()}
                  onBack={() => setDay(null)} onStep={stepDay} />
              </ViewLayer>
            ) : (
              <ViewLayer key="overview" initial={slide(-1)} animate={{ opacity: 1, x: 0 }} exit={slide(-1)} transition={swap}>
                <div className={s.toolbar}>
                  <RubberSegment options={RANGE_OPTIONS} value={range} onChange={(v) => { setRange(v); setWeekOffset(0); }} size="sm" label="Insights range" />
                  <AnimatePresence initial={false}>
                  {isWeek && (
                    <motion.div key="weekNav" className={s.weekNav} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: dur.quick, ease: ease.out }}>
                      <IconButton label="Previous week" onClick={() => setWeekOffset((w) => w + 1)}><ChevronLeft size={16} /></IconButton>
                      <span className={s.weekTitle}>
                        <AnimatePresence initial={false} mode="popLayout">
                          <motion.span key={weekOffset} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: dur.quick, ease: ease.out }}>
                            {weekLabel(new Date(), weekOffset)}
                          </motion.span>
                        </AnimatePresence>
                      </span>
                      <IconButton label="Next week" onClick={() => setWeekOffset((w) => Math.max(0, w - 1))} disabled={weekOffset === 0}><ChevronRight size={16} /></IconButton>
                    </motion.div>
                  )}
                  </AnimatePresence>
                </div>

                <div className={s.summaryGrid}>
                  <div className={s.card}>
                    <span className={s.cardValue}>{formatDuration(data.spanMinutes)}</span>
                    <span className={s.cardLabel}>{data.spanLabel}</span>
                  </div>
                  <div className={s.card}>
                    <span className={s.cardValue}>{data.spanCompleted}</span>
                    <span className={s.cardLabel}>Completed</span>
                    <span className={s.cardSub}>{completionPct}% of {data.spanTotal}</span>
                  </div>
                  <div className={s.card}>
                    <span className={s.cardValue}>{data.streakDays}d</span>
                    <span className={s.cardLabel}>Streak</span>
                  </div>
                  <div className={s.card}>
                    <span className={s.cardValue}>{formatDuration(data.avgDailyMin)}</span>
                    <span className={s.cardLabel}>Daily avg</span>
                  </div>
                </div>

                <div className={s.section}>
                  <div className={s.chart} style={{ gridTemplateColumns: `repeat(${data.buckets.length}, minmax(0, 1fr))` }}
                    role={isWeek ? "group" : "img"} aria-label={isWeek ? "Days of the week: pick one to see its 24 hours" : `Focus minutes, ${data.spanLabel.toLowerCase()}`}>
                    <AnimatePresence initial={false} mode="popLayout">
                    {data.buckets.map((b, i) => {
                      const pct = b.minutes > 0 ? Math.max(6, Math.round((b.minutes / maxMin) * 100)) : 2;
                      const future = b.start > Date.now();
                      const title = `${b.fullLabel}: ${formatDuration(b.minutes)} (${b.sessions} completed)`;
                      const inner = <>
                        <div className={s.barTrack}>
                          <div className={cx(s.bar, b.minutes > 0 && s.barActive, b.isCurrent && s.barToday)} style={{ height: `${pct}%` }} />
                        </div>
                        <span className={cx(s.barLabel, b.isCurrent && s.barLabelToday)}>{b.label}</span>
                      </>;
                      // One element type in every range: bar i keeps its identity across switches and morphs height.
                      return (
                        // layout: when the bar count changes (7 / 12 / 5) each bar glides to its new slot; new ones fade in.
                        <motion.button key={i} type="button" className={cx(s.barCol, isWeek && s.barBtn)} disabled={!isWeek || future}
                          layout={reduce ? false : "position"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                          transition={{ duration: dur.base, ease: ease.out }}
                          title={isWeek && !future ? `${title} · open the day` : title}
                          aria-label={isWeek ? `${b.fullLabel}, ${formatDuration(b.minutes)} focused. Open the day` : title}
                          onClick={() => setDay(new Date(b.start))}>{inner}</motion.button>
                      );
                    })}
                    </AnimatePresence>
                  </div>
                </div>

                <div className={s.section}>
                  <h3 className={s.sectionTitle}>By subject</h3>
                  <div className={s.subjectList}>
                    <AnimatePresence initial={false}>
                      {data.subjects.length === 0 && (
                        <motion.p key="none" className={s.subjectNone} {...fold}>No focus time in this range</motion.p>
                      )}
                      {data.subjects.map((subj) => (
                        <motion.div key={subj.name} className={s.subjectRowWrap} {...fold}>
                          <div className={s.subjectRow}>
                            <span className={s.subjectName}>{subj.name}</span>
                            <div className={s.subjectTrack}>
                              <div className={s.subjectFill} style={{ width: `${Math.max(4, Math.round((subj.minutes / maxSubjMin) * 100))}%` }} />
                            </div>
                            <span className={s.subjectMeta}>{formatDuration(subj.minutes)}</span>
                          </div>
                        </motion.div>
                      ))}
                    </AnimatePresence>
                  </div>
                </div>

                <div className={s.section}>
                  <button type="button" className={s.recentToggle} aria-expanded={showRecent} onClick={() => setShowRecent((v) => !v)}>
                    <ChevronRight size={14} className={cx(s.chev, showRecent && s.chevOpen)} />
                    {showRecent ? "Hide recent sessions" : "View recent sessions"}
                  </button>
                  <AnimatePresence initial={false}>
                    {showRecent && (
                      <motion.div key="recent" className={s.recentClip}
                        initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={reduce ? { duration: 0 } : { duration: dur.base, ease: ease.out }}>
                        <div className={s.recentList}>
                          {data.recent.map((r) => {
                            const done = Number(r.completed) === 1;
                            return (
                              <div key={r.id} className={s.recentRow}>
                                <div className={s.recentLeft}>
                                  <span className={s.recentTitle}>{r.todo_title || "Free focus"}</span>
                                  <span className={s.recentWhen}>
                                    {format(new Date(Number(r.started_at)), "MMM d, h:mm a")}
                                    {r.subject_name ? ` · ${r.subject_name}` : ""}
                                  </span>
                                </div>
                                <div className={s.recentRight}>
                                  <span>{Math.round(sessionMinutes(r))}m</span>
                                  <span className={cx(s.badge, done && s.badgeDone)}>{done ? "Done" : "Stopped"}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </ViewLayer>
            )}
          </AnimatePresence>
          </AutoHeight>
        )}
      </div>
    </Modal>
  );
}

/** One day on a 24-hour column: focus sessions solid (stopped ones outlined), breaks faint, blocker sessions marked. */
function DayView({ day, rows, canNext, onBack, onStep }: {
  day: Date; rows: SessionRow[]; reduce: boolean; canNext: boolean; onBack: () => void; onStep: (n: number) => void;
}) {
  const t = useMemo(() => dayTimeline(rows, day), [rows, day]);
  const backRef = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState<DayBlock | null>(null);
  const totalPx = 24 * HOUR_PX; // the whole day fits: no scrolling
  useEffect(() => { backRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { setHover(null); }, [day]);

  const nowFrac = (() => {
    const n = new Date();
    if (n.toDateString() !== day.toDateString()) return null;
    return (n.getHours() * 60 + n.getMinutes()) / (24 * 60);
  })();

  return (
    <>
      <div className={s.dayHead}>
        <button ref={backRef} type="button" className={s.backBtn} onClick={onBack}><ChevronLeft size={15} /> Week</button>
        <h3 className={s.dayTitle}>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span key={day.getTime()} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: dur.quick, ease: ease.out }}>
              {format(day, "EEEE, MMMM d")}
            </motion.span>
          </AnimatePresence>
        </h3>
        <div className={s.weekNav}>
          <IconButton label="Previous day" onClick={() => onStep(-1)}><ChevronLeft size={16} /></IconButton>
          <IconButton label="Next day" onClick={() => onStep(1)} disabled={!canNext}><ChevronRight size={16} /></IconButton>
        </div>
      </div>

      <p className={s.daySummary}>
        {t.focusSessions === 0 ? "No focus sessions this day"
          : `${formatDuration(t.focusMinutes)} focused · ${t.focusSessions} ${t.focusSessions === 1 ? "session" : "sessions"}`
            + (t.breakMinutes >= 1 ? ` · ${formatDuration(t.breakMinutes)} of breaks` : "")
            + (t.first != null ? ` · first at ${format(new Date(t.first), "h:mm a")}` : "")}
      </p>

      <div className={s.dayFrame}>
        <div className={s.dayGrid} style={{ height: totalPx, ["--hour" as string]: `${HOUR_PX}px` }} onMouseLeave={() => setHover(null)}>
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className={s.hourLabel} style={{ top: h * HOUR_PX }}>{format(new Date(2000, 0, 1, h), "h a")}</span>
          ))}
          {nowFrac != null && <div className={s.nowLine} style={{ top: nowFrac * totalPx }} />}
          <AnimatePresence initial={false}>
            <motion.div key={day.getTime()} className={s.dayLayer} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              transition={{ duration: dur.quick, ease: ease.out }}>
              {t.blocks.map((b) => <Block key={b.id} b={b} totalPx={totalPx} onHover={setHover} />)}
            </motion.div>
          </AnimatePresence>
          <AnimatePresence>
            {hover && <HoverCard key={hover.id} b={hover} totalPx={totalPx} />}
          </AnimatePresence>
        </div>
      </div>
    </>
  );
}

const minutesText = (m: number) => {
  const r = Math.max(1, Math.round(m));
  if (r < 60) return `${r} min`;
  const h = Math.floor(r / 60), mm = r % 60;
  return mm ? `${h} h ${mm} min` : `${h} h`;
};

function blockLines(b: DayBlock): string[] {
  const span = (b.end - b.start) / 60_000;
  const paused = b.kind === "focus" ? span - b.minutes : 0;
  const lines = [b.kind === "focus" ? `Focused for ${minutesText(b.minutes)}` : `Break for ${minutesText(b.minutes)}`];
  if (paused >= 1) lines.push(`Paused for ${minutesText(paused)}`);
  lines.push(`${format(new Date(b.start), "h:mm a")} – ${format(new Date(b.end), "h:mm a")}`);
  return lines;
}

function Block({ b, totalPx, onHover }: { b: DayBlock; totalPx: number; onHover: (b: DayBlock | null) => void }) {
  const h = Math.max(6, b.height * totalPx - 2);
  const isBreak = b.kind !== "focus";
  const aria = [b.title, ...blockLines(b)].join(", ");
  return (
    <div className={cx(s.block, isBreak ? s.blockBreak : b.completed ? s.blockDone : s.blockStopped)}
      style={{ top: b.top * totalPx + 1, height: h }} aria-label={aria} role="img"
      onMouseEnter={() => onHover(b)}>
      {h >= 16 && (
        <span className={s.blockText}>
          {b.blocker === "strict" && <Lock size={11} className={s.blockIcon} aria-hidden />}
          {b.blocker === "soft" && <Shield size={11} className={s.blockIcon} aria-hidden />}
          <span className={s.blockTitle}>{b.title}</span>
        </span>
      )}
    </div>
  );
}

/** Details for the hovered block, beside it (below it when it sits near the top). */
function HoverCard({ b, totalPx }: { b: DayBlock; totalPx: number }) {
  const top = b.top * totalPx;
  const below = top < 70;
  return (
    <motion.div className={s.hoverCard} role="tooltip"
      style={below ? { top: top + Math.max(6, b.height * totalPx) + 6 } : { bottom: totalPx - top + 6 }}
      initial={{ opacity: 0, y: below ? -3 : 3 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
      transition={{ duration: dur.quick, ease: ease.out }}>
      <span className={s.hoverTitle}>
        {b.blocker === "strict" && <Lock size={11} aria-hidden />}
        {b.title}{b.subject ? ` · ${b.subject}` : ""}
      </span>
      {blockLines(b).map((l) => <span key={l}>{l}</span>)}
    </motion.div>
  );
}

/** One Insights view. While it leaves, it is marked like a leaving screen so its scrollbars are hidden (global.css). */
function ViewLayer(props: HTMLMotionProps<"div">) {
  const present = useIsPresent();
  return <motion.div {...props} className={s.view} data-screen-exiting={!present || undefined} />;
}

/** Glides its height when its content changes size (overview <-> day), instead of snapping the dialog. */
function AutoHeight({ children, reduce }: { children: ReactNode; reduce: boolean }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const last = useRef<number | null>(null);
  useLayoutEffect(() => {
    const o = outer.current, i = inner.current;
    if (!o || !i) return;
    const ro = new ResizeObserver(() => {
      const h = i.offsetHeight;
      const from = last.current;
      last.current = h;
      if (from === null || reduce || Math.abs(from - h) < 2) return;
      o.getAnimations().forEach((a) => a.cancel());
      o.animate([{ height: `${from}px` }, { height: `${h}px` }], { duration: dur.base * 1000, easing: `cubic-bezier(${ease.out.join(",")})` });
    });
    ro.observe(i);
    return () => ro.disconnect();
  }, [reduce]);
  return <div ref={outer} className={s.autoHeight}><div ref={inner} className={s.autoInner}>{children}</div></div>;
}
