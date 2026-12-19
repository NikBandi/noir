/**
 * Motion presets for motion/react, matching src/styles/motion.css.
 * Springs use bounce 0 by default (interruptible, no overshoot); momentum keeps a hint of bounce for gestures.
 */
import { useReducedMotion, type Transition } from "motion/react";
import { createContext, useContext } from "react";

export const spring = {
  /** General layout / panel motion. */
  default: { type: "spring", visualDuration: 0.3, bounce: 0 },
  /** Small things: indicators, menus, list items. */
  snappy: { type: "spring", visualDuration: 0.2, bounce: 0 },
  /** Gesture release / drag settle; carries velocity. */
  momentum: { type: "spring", visualDuration: 0.45, bounce: 0.15 },
} as const satisfies Record<string, Transition>;

/** Cubic-bezier arrays mirroring the CSS curves. */
export const ease = {
  out: [0.23, 1, 0.32, 1],
  inOut: [0.77, 0, 0.175, 1],
  drawer: [0.32, 0.72, 0, 1],
} as const;

/** Durations in seconds (CSS tokens: --dur-quick / --dur-base / --dur-panel). */
export const dur = { instant: 0.08, quick: 0.15, base: 0.2, panel: 0.28 } as const;

/** Fade used when motion is reduced. */
export const fade: Transition = { duration: dur.quick, ease: ease.out };

export type MotionLevel = "full" | "reduced" | "off";

export const MotionLevelContext = createContext<{ level: MotionLevel; setLevel: (l: MotionLevel) => void }>({
  level: "full", setLevel: () => {},
});

/** The user's motion setting (Settings → Motion). */
export const useMotionLevel = () => useContext(MotionLevelContext);

/** True when movement should be dropped: OS reduced-motion, or the app setting is Reduced / Off. */
export function useReduceMotion(): boolean {
  const os = useReducedMotion();
  const { level } = useMotionLevel();
  return level !== "full" || !!os;
}
