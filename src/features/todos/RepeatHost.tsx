/** Makes repeating tasks' copies: once on launch, then whenever the local date changes (checked each minute). */
import { useEffect } from "react";
import { todayKey } from "../../lib/dates";
import { ensureRepeats } from "./repeats";

export function RepeatHost() {
  useEffect(() => {
    let day = "";
    // A failed run clears `day`, so the next tick (within a minute) tries again instead of waiting for midnight.
    const tick = () => {
      const now = todayKey();
      if (now === day) return;
      day = now;
      ensureRepeats(now).catch((e) => { console.error(e); day = ""; });
    };
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, []);
  return null;
}
