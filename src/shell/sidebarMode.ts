import { useSyncExternalStore } from "react";
import { getSetting, setSetting } from "../lib/settings";

/**
 * Two independent settings:
 * - open: the sidebar takes layout width. Collapsed: no width; it peeks in as an overlay from the left edge.
 * - compact: when open, show the 60px icon rail instead of the full sidebar.
 */
const K_OPEN = "sidebar.open";
const K_COMPACT = "sidebar.compact";
const K_MODE = "sidebar.mode"; // legacy: "expanded" | "icons" | "hidden"
const K_LEGACY = "sidebar.collapsed"; // older legacy boolean: true = icon rail

/** Derived view of the two settings, for summaries. */
export type SidebarMode = "expanded" | "icons" | "hidden";

let state = { open: true, compact: false };
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Loads once; migrates `sidebar.mode` (and the older `sidebar.collapsed`) into `sidebar.open` + `sidebar.compact`. */
export const sidebarModeReady: Promise<void> = (async () => {
  try {
    const [open, compact] = await Promise.all([getSetting<unknown>(K_OPEN, null), getSetting<unknown>(K_COMPACT, null)]);
    if (typeof open === "boolean" || typeof compact === "boolean") {
      state = { open: open !== false, compact: compact === true };
    } else {
      const mode = await getSetting<unknown>(K_MODE, null);
      const legacy = mode == null ? await getSetting<unknown>(K_LEGACY, false) : null;
      const m = mode === "icons" || mode === "hidden" || mode === "expanded" ? mode : legacy === true ? "icons" : "expanded";
      state = { open: m !== "hidden", compact: m === "icons" };
      if (mode != null || legacy === true) {
        await Promise.all([setSetting(K_OPEN, state.open), setSetting(K_COMPACT, state.compact)]);
      }
    }
  } catch (e) { console.error(e); }
  loaded = true;
  emit();
})();

export function setSidebarOpen(open: boolean) {
  if (open === state.open) return;
  state = { ...state, open };
  emit();
  setSetting(K_OPEN, open).catch((e) => console.error(e));
}

export function setSidebarCompact(compact: boolean) {
  if (compact === state.compact) return;
  state = { ...state, compact };
  emit();
  setSetting(K_COMPACT, compact).catch((e) => console.error(e));
}

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useSidebarOpen = () => useSyncExternalStore(subscribe, () => state.open);
export const useSidebarCompact = () => useSyncExternalStore(subscribe, () => state.compact);
/** "hidden" when collapsed, else "icons" / "expanded" by the compact setting. */
export const useSidebarMode = (): SidebarMode =>
  useSyncExternalStore(subscribe, () => (!state.open ? "hidden" : state.compact ? "icons" : "expanded"));
export const useSidebarModeLoaded = () => useSyncExternalStore(subscribe, () => loaded);
