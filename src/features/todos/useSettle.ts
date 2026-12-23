import { useCallback, useEffect, useRef, useState } from "react";
import { useMotionLevel } from "../../lib/motion";
import { COMPLETE_MS, completeInstantly } from "./completing";

/** How long a just-completed row stays in place (tick + strike draw) before it settles to the bottom. */
export const SETTLE_MS = COMPLETE_MS;

/**
 * Holds just-completed items in place for a beat so the tick and strike-through can draw, then lets
 * them move (a layout animation carries them down). Skipped for keyboard ticks and reduced / off motion.
 */
export function useSettle() {
  const { level } = useMotionLevel();
  const [settling, setSettling] = useState<ReadonlySet<string>>(() => new Set());
  const timers = useRef(new Map<string, number>());
  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);

  const hold = useCallback((id: string) => {
    if (level !== "full" || completeInstantly()) return;
    window.clearTimeout(timers.current.get(id));
    setSettling((s) => new Set(s).add(id));
    timers.current.set(id, window.setTimeout(() => {
      timers.current.delete(id);
      setSettling((s) => { const n = new Set(s); n.delete(id); return n; });
    }, SETTLE_MS));
  }, [level]);

  return { settling, hold };
}
