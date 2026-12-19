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
