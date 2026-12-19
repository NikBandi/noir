/** The lock-in view: its open state, the zoom origin, and the "Auto full screen" setting, shared app-wide. */
import { useEffect, useState } from "react";
import { getSetting, setSetting } from "../../lib/settings";

/* ---- "Auto full screen" (focus.autoFullscreen, default on): starting or resuming focus zooms in. ---- */
const AUTO_KEY = "focus.autoFullscreen";
let auto = true;
let autoLoaded: Promise<void> | null = null;
const autoSubs = new Set<(v: boolean) => void>();
export function setAutoFullscreen(v: boolean) { auto = v; autoSubs.forEach((f) => f(v)); void setSetting(AUTO_KEY, v); }
export function useAutoFullscreen(): boolean {
  const [v, setV] = useState(auto);
  useEffect(() => {
    autoSubs.add(setV);
    autoLoaded ??= getSetting<boolean>(AUTO_KEY, true).then((x) => { auto = x; autoSubs.forEach((f) => f(x)); });
    setV(auto);
    return () => { autoSubs.delete(setV); };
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
export const isLockInViewOpen = () => viewOpen;
export function setLockInView(v: boolean) { viewOpen = v; viewSubs.forEach((f) => f(v)); }
export function useLockInView(): boolean {
  const [v, setV] = useState(viewOpen);
  useEffect(() => { viewSubs.add(setV); setV(viewOpen); return () => { viewSubs.delete(setV); }; }, []);
  return v;
}
