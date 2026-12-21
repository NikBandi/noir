import { useEffect, useSyncExternalStore } from "react";
import { getSetting, setSetting } from "../../lib/settings";

/** Settings > Editor > "Auto-hide formatting bar" (default off): the notes toolbar shows only on hover or focus. */
const KEY = "editor.autoHideToolbar";
let on = false;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  loading ??= getSetting(KEY, false).then((v) => { on = v === true; emit(); }).catch(console.error);
  return loading;
}
function subscribe(f: () => void) { load(); subs.add(f); return () => { subs.delete(f); }; }

export function setAutoHideToolbar(v: boolean) {
  on = v;
  emit();
  setSetting(KEY, v).catch(console.error);
}
export function useAutoHideToolbar(): boolean {
  useEffect(() => { load(); }, []);
  return useSyncExternalStore(subscribe, () => on);
}
