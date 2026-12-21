/**
 * Shared wall clock. useNow(ms) re-renders every `ms`, aligned to the clock (a minute display flips on the minute).
 * Every component asking for the same rate shares one timer, and all of them catch up at once when the window is
 * shown again (timers are throttled or frozen while it is hidden).
 */
import { useCallback, useSyncExternalStore } from "react";

interface Tick { now: Date; subs: Set<() => void>; timer: number }
const ticks = new Map<number, Tick>();

function start(ms: number, tick: Tick) {
  const step = () => {
    tick.now = new Date();
    tick.subs.forEach((f) => f());
    if (tick.subs.size) tick.timer = window.setTimeout(step, ms - (Date.now() % ms)); // last one left: stop
  };
  tick.timer = window.setTimeout(step, ms - (Date.now() % ms));
}

function resyncAll() {
  if (document.visibilityState !== "visible") return;
  for (const t of ticks.values()) { t.now = new Date(); t.subs.forEach((f) => f()); }
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", resyncAll);
  window.addEventListener("focus", resyncAll);
}

/** The entry for a rate; its value is stable between ticks (useSyncExternalStore needs that before subscribing). */
function entry(ms: number): Tick {
  let tick = ticks.get(ms);
  if (!tick) { tick = { now: new Date(), subs: new Set(), timer: 0 }; ticks.set(ms, tick); }
  return tick;
}

function subscribe(ms: number, fn: () => void): () => void {
  const tick = entry(ms);
  if (!tick.subs.size) { tick.now = new Date(); start(ms, tick); } // idle since its last use: refresh first
  tick.subs.add(fn);
  return () => {
    tick.subs.delete(fn);
    if (!tick.subs.size) window.clearTimeout(tick.timer);
  };
}

/** An idle entry (no subscribers) is refreshed when read, so a screen reopened later never renders an old time. */
function snapshot(ms: number): Date {
  const t = entry(ms);
  if (!t.subs.size && Date.now() - t.now.getTime() >= ms) t.now = new Date();
  return t.now;
}

export function useNow(ms: number): Date {
  const sub = useCallback((fn: () => void) => subscribe(ms, fn), [ms]);
  const get = useCallback(() => snapshot(ms), [ms]);
  return useSyncExternalStore(sub, get);
}
