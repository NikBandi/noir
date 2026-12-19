/**
 * "Start Noir with Windows" (tauri-plugin-autostart). Off by default; the login entry passes
 * --minimized so Noir starts in the tray. The OS entry is the source of truth (no DB setting).
 */
import { useCallback, useEffect, useState } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";

const CHANGED = "noir:autostart-changed";

export async function setAutostart(on: boolean): Promise<void> {
  if (on) await enable();
  else await disable();
  window.dispatchEvent(new Event(CHANGED));
}

/** [enabled (null while loading), setter]. */
export function useAutostart(): [boolean | null, (on: boolean) => Promise<void>] {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => { isEnabled().then((v) => { if (alive) setOn(v); }).catch(() => { if (alive) setOn(false); }); };
    load();
    window.addEventListener(CHANGED, load);
    return () => { alive = false; window.removeEventListener(CHANGED, load); };
  }, []);
  const set = useCallback(async (v: boolean) => {
    setOn(v);
    try { await setAutostart(v); } catch (e) { console.error("[autostart] toggle failed", e); setOn(!v); }
  }, []);
  return [on, set];
}
