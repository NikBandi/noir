/**
 * Global focus-session (pomodoro) engine. Mounted once in App so timers survive navigation.
 * Other features use only `useFocus()`.
 *
 * The timer is timestamp-driven: a running phase stores `endsAt`, and `remainingMs` is derived from the clock
 * (~every 250 ms, plus on window focus / visibility change), so throttled or hidden windows stay accurate.
 * Engine state is persisted to settings key `focus.active` so a running session survives an app restart.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { runQuitGuards } from "../../lib/quitGuard";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "../../app/contextMenu";
import { useNav } from "../../app/nav";
import { db, newId } from "../../lib/db";
import { getSetting, setSetting } from "../../lib/settings";
import { startOfDayMs } from "../../lib/dates";
import { soundPlay } from "../../lib/native";
import { isSfxEnabled, sfx } from "../../lib/sfx";
import { cleanupBlocking, startBlocking, stopBlocking } from "./blocker";

export type FocusPhase = "focus" | "short" | "long";
export type FocusStatus = "idle" | "running" | "paused";
export type BlockerMode = "off" | "soft" | "strict";

export interface FocusDurations { focus: number; short: number; long: number } // minutes
export interface FocusStats { sessions: number; minutes: number }

const completeSubs = new Set<(phase: FocusPhase) => void>();
/** Fires when a phase runs to its end (not on stop / skip). Used for the quiet "Session complete" moment. */
export function onFocusPhaseComplete(fn: (phase: FocusPhase) => void): () => void {
  completeSubs.add(fn);
  return () => { completeSubs.delete(fn); };
}

export const PHASE_LABEL: Record<FocusPhase, string> = { focus: "Focus", short: "Short break", long: "Long break" };

export interface FocusApi {
  phase: FocusPhase;
  status: FocusStatus;
  remainingMs: number;
  todoId: string | null;
  /** Navigate to Focus and start a focus session, optionally tied to a todo. */
  lockIn: (todoId?: string | null) => void;

  // ---- additions ----
  /** Full length of the current phase in ms (for progress). */
  plannedMs: number;
  /** Epoch ms the running phase ends at; null when idle or paused. */
  endsAt: number | null;
  /** Title of the linked todo, if any. */
  todoTitle: string | null;
  /** Blocker mode for the current/next session. */
  blockerMode: BlockerMode;
  /** True while a strict focus phase is active: ending early needs a 5 s hold and the blocker mode is locked. */
  locked: boolean;
  /** Focus phases completed toward the next long break. */
  cycle: number;
  durations: FocusDurations;
  longEvery: number;
  autoStart: boolean;
  blockerDefault: BlockerMode;
  /** Today's focus stats (completed sessions, minutes focused). */
  stats: FocusStats;
  /** Settings and any persisted session have been loaded. */
  ready: boolean;

  /** Start the given phase (defaults to the selected one). No-op if a session is active. */
  start: (phase?: FocusPhase) => void;
  pause: () => void;
  resume: () => void;
  /** End the current phase early (logged with completed = 0). */
  stop: () => void;
  /** End the current phase early (if active) and move to the next phase. */
  skip: () => void;
  /** Select a phase while idle. */
  setPhase: (p: FocusPhase) => void;
  setTodo: (todoId: string | null) => void;
  /** Ignored while `locked`. */
  setBlockerMode: (m: BlockerMode) => void;
  setPhaseMinutes: (p: FocusPhase, minutes: number) => void;
  setDurations: (d: FocusDurations) => void;
  setLongEvery: (n: number) => void;
  setAutoStart: (v: boolean) => void;
  setBlockerDefault: (m: BlockerMode) => void;
  refreshStats: () => void;
}

interface Engine {
  phase: FocusPhase;
  status: FocusStatus;
  endsAt: number | null;
  remainingMs: number; // authoritative while idle/paused
  plannedMs: number;
  todoId: string | null;
  blockerMode: BlockerMode;
  cycle: number;
  sessionId: string | null;
}

interface Config { durations: FocusDurations; longEvery: number; autoStart: boolean; blockerDefault: BlockerMode }

const DEFAULT_CONFIG: Config = { durations: { focus: 25, short: 5, long: 15 }, longEvery: 4, autoStart: false, blockerDefault: "off" };
const MIN = 60_000;

const logErr = (e: unknown) => console.error("[focus]", e);

async function notify(title: string, body: string) {
  try {
    let ok = await isPermissionGranted();
    if (!ok) ok = (await requestPermission()) === "granted";
    if (ok) sendNotification({ title, body });
  } catch (e) { logErr(e); }
}

/** `activeMs`: time actually spent running (pauses excluded); stats use it instead of ended - started. */
async function finalizeSession(id: string | null, endedAt: number, completed: boolean, activeMs: number) {
  if (!id) return;
  await (await db()).execute(
    "UPDATE focus_sessions SET ended_at = $1, completed = $2, active_ms = $3, updated_at = $4 WHERE id = $5 AND ended_at IS NULL",
    [endedAt, completed ? 1 : 0, Math.max(0, Math.round(activeMs)), Date.now(), id],
  );
}

/** Running time so far in the current phase: remaining time only shrinks while running. */
function activeMsOf(e: Engine, at = Date.now()): number {
  const remaining = e.status === "running" && e.endsAt != null ? Math.max(0, e.endsAt - at) : e.remainingMs;
  return Math.max(0, e.plannedMs - remaining);
}

/**
 * Minutes focused for a focus_sessions row: completed = planned length; stopped early = active (unpaused) time,
 * or for rows from before active_ms existed, wall time capped at the planned length.
 */
export const FOCUS_MINUTES_SQL = `CASE WHEN completed = 1 THEN planned_min
  WHEN active_ms IS NOT NULL THEN MIN(planned_min, active_ms / 60000.0)
  WHEN ended_at IS NOT NULL THEN MIN(planned_min, (ended_at - started_at) / 60000.0)
  ELSE 0 END`;

/** Phase that follows `phase`. `cycle` is the count *after* the phase ended. */
function nextPhase(phase: FocusPhase, cycle: number, longEvery: number): FocusPhase {
  if (phase !== "focus") return "focus";
  return cycle >= longEvery ? "long" : "short";
}

const FocusContext = createContext<FocusApi | null>(null);

export function FocusProvider({ children }: { children: ReactNode }) {
  const { go } = useNav();

  const [cfg, setCfg] = useState<Config>(DEFAULT_CONFIG);
  const cfgRef = useRef(cfg);
  const [engine, setEngine] = useState<Engine>(() => ({
    phase: "focus", status: "idle", endsAt: null, remainingMs: DEFAULT_CONFIG.durations.focus * MIN,
    plannedMs: DEFAULT_CONFIG.durations.focus * MIN, todoId: null, blockerMode: "off", cycle: 0, sessionId: null,
  }));
  const engRef = useRef(engine);
  const [live, setLive] = useState(engine.remainingMs);
  const [ready, setReady] = useState(false);
  const [stats, setStats] = useState<FocusStats>({ sessions: 0, minutes: 0 });
  const [todoTitle, setTodoTitle] = useState<string | null>(null);
  const completing = useRef(false);
  const restored = useRef(false);

  const durMs = (p: FocusPhase, c: Config = cfgRef.current) => c.durations[p] * MIN;

  const commit = (next: Engine) => {
    engRef.current = next;
    setEngine(next);
    setLive(next.status === "running" && next.endsAt ? Math.max(0, next.endsAt - Date.now()) : next.remainingMs);
    setSetting("focus.active", next).catch(logErr);
  };

  const updateCfg = (patch: Partial<Config>) => {
    const next = { ...cfgRef.current, ...patch };
    cfgRef.current = next;
    setCfg(next);
    return next;
  };

  const refreshStats = () => {
    (async () => {
      const rows = await (await db()).select<{ sessions: number | null; minutes: number | null }[]>(
        `SELECT
           SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END) AS sessions,
           SUM(${FOCUS_MINUTES_SQL}) AS minutes
         FROM focus_sessions
         WHERE kind = 'focus' AND deleted_at IS NULL AND started_at >= $1`,
        [startOfDayMs()],
      );
      const r = rows[0];
      setStats({ sessions: r?.sessions ?? 0, minutes: Math.round(r?.minutes ?? 0) });
    })().catch(logErr);
  };

  const blockerOn = (e: Pick<Engine, "phase" | "blockerMode">) => e.phase === "focus" && e.blockerMode !== "off";

  /** Insert a session row and start the phase running. */
  const beginPhase = (phase: FocusPhase, base: Engine) => {
    const plannedMin = cfgRef.current.durations[phase];
    const plannedMs = plannedMin * MIN;
    const t = Date.now();
    const id = newId();
    const loggedMode: BlockerMode = phase === "focus" ? base.blockerMode : "off";
    (async () => {
      await (await db()).execute(
        `INSERT INTO focus_sessions (id, kind, planned_min, started_at, completed, todo_id, blocker_mode, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 0, $5, $6, $4, $4)`,
        [id, phase, plannedMin, t, base.todoId, loggedMode],
      );
    })().catch(logErr);
    if (blockerOn({ phase, blockerMode: base.blockerMode })) startBlocking(base.blockerMode, t + plannedMs).catch(logErr);
    commit({ ...base, phase, status: "running", endsAt: t + plannedMs, remainingMs: plannedMs, plannedMs, sessionId: id });
  };

  const idleAt = (phase: FocusPhase, base: Engine): Engine => ({
    ...base, phase, status: "idle", endsAt: null, remainingMs: durMs(phase), plannedMs: durMs(phase), sessionId: null,
  });

  /** End the active phase (if any) and release the blocker. */
  const endActive = (completed: boolean, endedAt = Date.now()) => {
    const e = engRef.current;
    if (e.status === "idle") return;
    finalizeSession(e.sessionId, endedAt, completed, completed ? e.plannedMs : activeMsOf(e, endedAt)).catch(logErr).finally(refreshStats);
    if (blockerOn(e)) stopBlocking().catch(logErr);
  };

  const complete = () => {
    const e = engRef.current;
    if (e.status !== "running" || completing.current) return;
    completing.current = true;
    try {
      endActive(true, e.endsAt ?? Date.now());
      const c = cfgRef.current;
      const cycle = e.phase === "focus" ? (e.cycle >= c.longEvery ? 0 : e.cycle) + 1 : e.phase === "long" ? 0 : e.cycle;
      const next = nextPhase(e.phase, cycle, c.longEvery);

      // Lofi UI sounds replace the built-in chime when enabled (alarms are separate and untouched).
      if (isSfxEnabled()) sfx("chime");
      else soundPlay("builtin:soft").catch(logErr);
      completeSubs.forEach((fn) => { try { fn(e.phase); } catch (err) { logErr(err); } });
      const title = e.phase === "focus" ? "Focus session complete" : "Break's over";
      const body = e.phase === "focus"
        ? `${next === "long" ? "Long" : "Short"} break — ${c.durations[next]} min.`
        : "Ready to lock in again?";
      notify(title, body);

      const base = { ...e, cycle, sessionId: null };
      if (c.autoStart) beginPhase(next, base);
      else commit(idleAt(next, base));
    } finally {
      completing.current = false;
    }
  };

  // ---- restore persisted config + session ----
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    (async () => {
      const [durations, longEvery, autoStart, blockerDefault, saved] = await Promise.all([
        getSetting<FocusDurations>("focus.durations", DEFAULT_CONFIG.durations),
        getSetting<number>("focus.longEvery", DEFAULT_CONFIG.longEvery),
        getSetting<boolean>("focus.autoStart", DEFAULT_CONFIG.autoStart),
        getSetting<BlockerMode>("focus.blockerDefault", DEFAULT_CONFIG.blockerDefault),
        getSetting<Engine | null>("focus.active", null),
      ]);
      const c = updateCfg({ durations: { ...DEFAULT_CONFIG.durations, ...durations }, longEvery, autoStart, blockerDefault });
      // Don't clobber a session the user started while settings were loading.
      if (engRef.current.status !== "idle") return;

      const fresh: Engine = { ...engRef.current, blockerMode: c.blockerDefault, todoId: saved?.todoId ?? null, cycle: saved?.cycle ?? 0 };
      if (saved && saved.status !== "idle" && saved.sessionId) {
        if (saved.status === "running" && saved.endsAt && saved.endsAt > Date.now()) {
          if (blockerOn(saved)) startBlocking(saved.blockerMode, saved.endsAt).catch(logErr);
          else cleanupBlocking().catch(logErr);
          commit(saved);
        } else if (saved.status === "paused") {
          if (blockerOn(saved)) startBlocking(saved.blockerMode).catch(logErr);
          else cleanupBlocking().catch(logErr);
          commit(saved);
        } else {
          // Ran out while the app was closed: count it as completed, quietly.
          cleanupBlocking().catch(logErr);
          await finalizeSession(saved.sessionId, saved.endsAt ?? Date.now(), true, saved.plannedMs).catch(logErr);
          const cycle = saved.phase === "focus" ? (saved.cycle >= c.longEvery ? 0 : saved.cycle) + 1 : saved.phase === "long" ? 0 : saved.cycle;
          commit(idleAt(nextPhase(saved.phase, cycle, c.longEvery), { ...fresh, cycle, blockerMode: saved.blockerMode }));
        }
      } else {
        cleanupBlocking().catch(logErr); // crash safety: no session to resume, so no blocks may remain
        commit(idleAt(saved?.phase ?? "focus", fresh));
      }
    })()
      .catch(logErr)
      .finally(() => { setReady(true); refreshStats(); });
  }, []);

  // ---- tick ----
  useEffect(() => {
    if (engine.status !== "running" || engine.endsAt == null) return;
    const endsAt = engine.endsAt;
    const tick = () => {
      const r = endsAt - Date.now();
      if (r > 0) { setLive(r); return; }
      setLive(0);
      // A stale tick (from before an auto-started next phase committed) must not complete the new phase.
      if (engRef.current.endsAt === endsAt) complete();
    };
    tick();
    const iv = window.setInterval(tick, 250);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [engine.status, engine.endsAt]);

  // ---- midnight: today's stats start over ----
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      const next = new Date();
      next.setHours(24, 0, 1, 0);
      timer = window.setTimeout(() => { refreshStats(); arm(); }, next.getTime() - Date.now());
    };
    arm();
    return () => window.clearTimeout(timer);
  }, []);

  // ---- Paused with blocking on: the block has no end, but the helper's expires after 3 h, so renew it hourly ----
  const pausedBlock = engine.status === "paused" && blockerOn(engine) ? engine.blockerMode : null;
  useEffect(() => {
    if (!pausedBlock) return;
    const id = window.setInterval(() => startBlocking(pausedBlock, null).catch(logErr), 60 * 60_000);
    return () => window.clearInterval(id);
  }, [pausedBlock]);

  // ---- Quit (tray or window close): refused during a strict session ----
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let latest = 0; // only the newest quit request may answer; Rust routes every reply to the newest one
    listen("quit-requested", () => {
      const req = ++latest;
      const locked = isLocked(engRef.current);
      if (locked) {
        invoke("quit_reply", { allow: false }).catch(logErr);
        toast("Strict focus is on. Noir can quit when the session ends.", { duration: 6000 });
        return;
      }
      // Other checks (e.g. "your alarms won't ring") may ask the user first.
      // Unblocking sites can take longer than Rust's 2 s answer window, so defer first.
      void (async () => {
        const allow = await runQuitGuards();
        if (req !== latest) return; // superseded: a stale "no" would otherwise answer the newer request
        if (allow) { await invoke("quit_defer").catch(logErr); await stopBlocking().catch(logErr); } // no sites left blocked after Noir exits
        await invoke("quit_reply", { allow });
      })().catch(logErr);
    })
      .then((u) => { if (cancelled) u(); else unlisten = u; })
      .catch(logErr);
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  // ---- linked todo title ----
  useEffect(() => {
    const id = engine.todoId;
    if (!id) { setTodoTitle(null); return; }
    let cancelled = false;
    (async () => {
      const rows = await (await db()).select<{ title: string }[]>("SELECT title FROM todos WHERE id = $1 AND deleted_at IS NULL", [id]);
      if (!cancelled) setTodoTitle(rows[0]?.title ?? null);
    })().catch(logErr);
    return () => { cancelled = true; };
  }, [engine.todoId]);

  // ---- actions ----
  const start = (phase?: FocusPhase) => {
    const e = engRef.current;
    if (e.status !== "idle") return;
    beginPhase(phase ?? e.phase, e);
  };

  const pause = () => {
    const e = engRef.current;
    if (e.status !== "running" || !e.endsAt) return;
    commit({ ...e, status: "paused", remainingMs: Math.max(0, e.endsAt - Date.now()), endsAt: null });
    // While paused the session has no end, so the site block mustn't expire at the old one (a strict-mode dodge):
    // re-apply with the default long expiry; resume sets it back to the real end.
    if (blockerOn(e)) startBlocking(e.blockerMode, null).catch(logErr);
  };

  const resume = () => {
    const e = engRef.current;
    if (e.status !== "paused") return;
    const endsAt = Date.now() + e.remainingMs;
    // The block expiry follows the new end time.
    if (blockerOn(e)) startBlocking(e.blockerMode, endsAt).catch(logErr);
    commit({ ...e, status: "running", endsAt });
  };

  const stop = () => {
    const e = engRef.current;
    if (e.status === "idle") return;
    endActive(false);
    commit(idleAt(e.phase, e));
  };

  const skip = () => {
    const e = engRef.current;
    if (isLocked(e)) return; // strict: only the 3-second hold may end a running session
    endActive(false);
    const c = cfgRef.current;
    // Skipping advances the rhythm exactly like completing does (so the long break is reachable),
    // but a skipped focus isn't recorded as completed in stats (endActive(false)).
    const cycle = e.phase === "focus" ? (e.cycle >= c.longEvery ? 0 : e.cycle) + 1 : e.phase === "long" ? 0 : e.cycle;
    const next = nextPhase(e.phase, cycle, c.longEvery);
    const base = { ...e, cycle, sessionId: null };
    if (e.status !== "idle" && c.autoStart) beginPhase(next, base);
    else commit(idleAt(next, base));
  };

  const setPhase = (p: FocusPhase) => {
    const e = engRef.current;
    if (e.status !== "idle" || e.phase === p) return;
    commit(idleAt(p, e));
  };

  const setTodo = (todoId: string | null) => {
    const e = engRef.current;
    if (e.todoId === todoId) return;
    if (e.sessionId && e.phase === "focus") {
      (async () => {
        await (await db()).execute("UPDATE focus_sessions SET todo_id = $1, updated_at = $2 WHERE id = $3", [todoId, Date.now(), e.sessionId]);
      })().catch(logErr);
    }
    commit({ ...e, todoId });
  };

  const isLocked = (e: Engine) => e.status !== "idle" && e.phase === "focus" && e.blockerMode === "strict";

  const setBlockerMode = (m: BlockerMode) => {
    const e = engRef.current;
    if (isLocked(e) || e.blockerMode === m) return;
    if (e.status !== "idle" && e.phase === "focus") {
      if (m === "off") stopBlocking().catch(logErr);
      else startBlocking(m, e.endsAt).catch(logErr);
      (async () => {
        await (await db()).execute("UPDATE focus_sessions SET blocker_mode = $1, updated_at = $2 WHERE id = $3", [m, Date.now(), e.sessionId]);
      })().catch(logErr);
    }
    commit({ ...e, blockerMode: m });
  };

  const setDurations = (d: FocusDurations) => {
    updateCfg({ durations: d });
    setSetting("focus.durations", d).catch(logErr);
    const e = engRef.current;
    if (e.status === "idle") commit(idleAt(e.phase, e));
  };
  const setPhaseMinutes = (p: FocusPhase, minutes: number) => setDurations({ ...cfgRef.current.durations, [p]: minutes });
  const setLongEvery = (n: number) => { updateCfg({ longEvery: n }); setSetting("focus.longEvery", n).catch(logErr); };
  const setAutoStart = (v: boolean) => { updateCfg({ autoStart: v }); setSetting("focus.autoStart", v).catch(logErr); };
  const setBlockerDefault = (m: BlockerMode) => {
    updateCfg({ blockerDefault: m });
    setSetting("focus.blockerDefault", m).catch(logErr);
    if (engRef.current.status === "idle") commit({ ...engRef.current, blockerMode: m });
  };

  const lockIn = (todoId?: string | null) => {
    const e = engRef.current;
    const tid = todoId === undefined ? e.todoId : todoId;
    if (e.status === "idle") {
      beginPhase("focus", { ...e, todoId: tid });
    } else if (e.phase === "focus") {
      if (tid !== e.todoId) setTodo(tid);
      if (engRef.current.status === "paused") resume();
    } else {
      // On a break: end it early and lock in.
      endActive(false);
      beginPhase("focus", { ...e, todoId: tid, cycle: e.phase === "long" ? 0 : e.cycle, sessionId: null });
    }
    go("focus");
  };

  const api: FocusApi = {
    phase: engine.phase,
    status: engine.status,
    remainingMs: engine.status === "running" ? live : engine.remainingMs,
    todoId: engine.todoId,
    lockIn,
    plannedMs: engine.plannedMs,
    endsAt: engine.endsAt,
    todoTitle,
    blockerMode: engine.blockerMode,
    locked: isLocked(engine),
    cycle: engine.cycle,
    durations: cfg.durations,
    longEvery: cfg.longEvery,
    autoStart: cfg.autoStart,
    blockerDefault: cfg.blockerDefault,
    stats,
    ready,
    start, pause, resume, stop, skip, setPhase, setTodo, setBlockerMode,
    setPhaseMinutes, setDurations, setLongEvery, setAutoStart, setBlockerDefault, refreshStats,
  };
  return <FocusContext.Provider value={api}>{children}</FocusContext.Provider>;
}

export function useFocus(): FocusApi {
  const ctx = useContext(FocusContext);
  if (!ctx) throw new Error("useFocus outside FocusProvider");
  return ctx;
}

/** mm:ss (or h:mm:ss for long phases). */
export function formatClock(ms: number): string {
  const t = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
