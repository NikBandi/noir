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

/** Where the zoom starts: the element the user just clicked (Lock in, Start, Full screen), if recent. */
export type Origin = { x: number; y: number; w: number; h: number; r: number };
let lastPress: { rect: DOMRect; radius: number; at: number } | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (e) => {
    const el = (e.target as Element | null)?.closest("button, [role=button]") as HTMLElement | null;
    if (!el) return;
    lastPress = { rect: el.getBoundingClientRect(), radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 8, at: Date.now() };
  }, true);
}
/** The origin for a view opening now: the last press within 1.5 s, else a small pill at screen center. */
export function zoomOrigin(): Origin {
  if (lastPress && Date.now() - lastPress.at < 1500) {
    const { rect, radius } = lastPress;
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height, r: radius };
  }
  const w = 160, h = 56;
  return { x: (innerWidth - w) / 2, y: (innerHeight - h) / 2, w, h, r: 28 };
}
const viewSubs = new Set<(v: boolean) => void>();
export function setLockInView(v: boolean) { viewOpen = v; viewSubs.forEach((f) => f(v)); }
export function useLockInView(): boolean {
  const [v, setV] = useState(viewOpen);
  useEffect(() => { viewSubs.add(setV); setV(viewOpen); return () => { viewSubs.delete(setV); }; }, []);
  return v;
}
