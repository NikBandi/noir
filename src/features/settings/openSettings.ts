/** Deep links into Settings: `const open = useOpenSettings(); open("blocklist")` or `open("auto-update")`. */
import { useCallback } from "react";
import { useNav } from "../../app/nav";
import type { SectionId, SettingId } from "./search";

export type SettingsTarget = SectionId | SettingId;
export const SETTINGS_TARGET_EVENT = "noir:settings-target";

let pending: SettingsTarget | null = null;

/** Read (and clear) the pending deep-link target. Used by SettingsPage. */
export function takeSettingsTarget(): SettingsTarget | null {
  const t = pending;
  pending = null;
  return t;
}

export function useOpenSettings(): (target?: SettingsTarget) => void {
  const nav = useNav();
  return useCallback((target?: SettingsTarget) => {
    pending = target ?? null;
    nav.go("settings");
    // If Settings is already mounted it listens for this; otherwise it reads `pending` on mount.
    window.dispatchEvent(new Event(SETTINGS_TARGET_EVENT));
  }, [nav]);
}
