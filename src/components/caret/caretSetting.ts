import { useEffect, useSyncExternalStore } from "react";
import { getSetting, setSetting } from "../../lib/settings";

export const SMOOTH_CARET_KEY = "editor.smoothCaret";

let enabled = true;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  loading ??= getSetting(SMOOTH_CARET_KEY, true)
    .then((v) => { enabled = v !== false; emit(); })
    .catch(console.error);
  return loading;
}

export function isSmoothCaretEnabled() { return enabled; }

export function subscribeSmoothCaret(f: () => void) {
  load();
  subs.add(f);
  return () => { subs.delete(f); };
}

export function setSmoothCaret(v: boolean) {
  enabled = v;
  emit();
  setSetting(SMOOTH_CARET_KEY, v).catch(console.error);
}

/** "Smooth caret" setting (default on), shared live across the app. */
export function useSmoothCaretEnabled(): boolean {
  useEffect(() => { load(); }, []);
  return useSyncExternalStore(subscribeSmoothCaret, isSmoothCaretEnabled);
}

/* ---- Caret smoothness: how the gliding caret's spring feels (editor.caretSmoothness). ---- */

export const CARET_SMOOTHNESS_KEY = "editor.caretSmoothness";
export type CaretSmoothness = "off" | "subtle" | "smooth" | "floaty";
const SMOOTHNESS: readonly CaretSmoothness[] = ["off", "subtle", "smooth", "floaty"];

/**
 * Natural frequency (rad/s) of the critically damped spring per level. Settle (~1% error) is about
 * 6.6 / omega: subtle ~45ms, smooth ~80ms, floaty ~150ms. 0 = no glide.
 */
export const SPRING_OMEGA: Record<CaretSmoothness, number> = { off: 0, subtle: 150, smooth: 85, floaty: 44 };

let smoothness: CaretSmoothness = "smooth";
let loadingSmooth: Promise<void> | null = null;
const smoothSubs = new Set<() => void>();

function loadSmoothness() {
  loadingSmooth ??= getSetting<string>(CARET_SMOOTHNESS_KEY, "smooth")
    .then((v) => { smoothness = SMOOTHNESS.includes(v as CaretSmoothness) ? (v as CaretSmoothness) : "smooth"; smoothSubs.forEach((f) => f()); })
    .catch(console.error);
  return loadingSmooth;
}

export function getCaretSmoothness(): CaretSmoothness { loadSmoothness(); return smoothness; }

function subscribeSmoothness(f: () => void) {
  loadSmoothness();
  smoothSubs.add(f);
  return () => { smoothSubs.delete(f); };
}

export function setCaretSmoothness(v: CaretSmoothness) {
  smoothness = v;
  smoothSubs.forEach((f) => f());
  setSetting(CARET_SMOOTHNESS_KEY, v).catch(console.error);
}

export function useCaretSmoothness(): CaretSmoothness {
  return useSyncExternalStore(subscribeSmoothness, () => smoothness);
}
