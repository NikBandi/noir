import { useSyncExternalStore } from "react";
import { getSetting, setSetting } from "../lib/settings";

/** expanded: full sidebar. icons: 60px rail. hidden: no layout width; peeks in as an overlay from the left edge. */
export type SidebarMode = "expanded" | "icons" | "hidden";
export const SIDEBAR_MODES: SidebarMode[] = ["expanded", "icons", "hidden"];

const K_MODE = "sidebar.mode";
const K_LEGACY = "sidebar.collapsed";

let mode: SidebarMode = "expanded";
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

const isMode = (v: unknown): v is SidebarMode => v === "expanded" || v === "icons" || v === "hidden";

/** Loads once; migrates the old boolean `sidebar.collapsed` into `sidebar.mode`. */
export const sidebarModeReady: Promise<void> = (async () => {
  try {
    const saved = await getSetting<unknown>(K_MODE, null);
    if (isMode(saved)) mode = saved;
    else {
      const legacy = await getSetting<unknown>(K_LEGACY, false);
      mode = legacy === true ? "icons" : "expanded";
      if (legacy === true) await setSetting(K_MODE, mode);
    }
  } catch (e) { console.error(e); }
  loaded = true;
  emit();
})();

export function setSidebarMode(next: SidebarMode) {
  if (next === mode) return;
  mode = next;
  emit();
  setSetting(K_MODE, next).catch((e) => console.error(e));
}

export const nextSidebarMode = (m: SidebarMode): SidebarMode => SIDEBAR_MODES[(SIDEBAR_MODES.indexOf(m) + 1) % SIDEBAR_MODES.length];

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useSidebarMode = () => useSyncExternalStore(subscribe, () => mode);
export const useSidebarModeLoaded = () => useSyncExternalStore(subscribe, () => loaded);
