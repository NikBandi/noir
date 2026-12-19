/** "Full screen during focus" (focus.autoFullscreen, default on): a shared live setting. */
import { useEffect, useState } from "react";
import { getSetting, setSetting } from "../../lib/settings";

const KEY = "focus.autoFullscreen";
let value = true;
let loaded: Promise<void> | null = null;
const subs = new Set<(v: boolean) => void>();

function load() {
  loaded ??= getSetting<boolean>(KEY, true).then((v) => { value = v; subs.forEach((f) => f(v)); });
  return loaded;
}

export function setAutoFullscreen(v: boolean) {
  value = v;
  subs.forEach((f) => f(v));
  void setSetting(KEY, v);
}

export function useAutoFullscreen(): boolean {
  const [v, setV] = useState(value);
  useEffect(() => {
    subs.add(setV);
    void load();
    setV(value);
    return () => { subs.delete(setV); };
  }, []);
  return v;
}

/* ---- The lock-in view's open state, shared app-wide (opened from the Focus page or automatically). ---- */
let viewOpen = false;
const viewSubs = new Set<(v: boolean) => void>();
export function setLockInView(v: boolean) { viewOpen = v; viewSubs.forEach((f) => f(v)); }
export function useLockInView(): boolean {
  const [v, setV] = useState(viewOpen);
  useEffect(() => { viewSubs.add(setV); setV(viewOpen); return () => { viewSubs.delete(setV); }; }, []);
  return v;
}
