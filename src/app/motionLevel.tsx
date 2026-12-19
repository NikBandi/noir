import { MotionConfig } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { getSetting, setSetting } from "../lib/settings";
import { MotionLevelContext, spring, type MotionLevel } from "../lib/motion";

const KEY = "motion.level";
const isLevel = (v: unknown): v is MotionLevel => v === "full" || v === "reduced" || v === "off";

/** Applies the Motion setting: data-motion on <html> (CSS) and MotionConfig (motion/react). */
export function MotionLevelProvider({ children }: { children: ReactNode }) {
  const [level, setLevelState] = useState<MotionLevel>("full");

  useEffect(() => {
    let live = true;
    getSetting<unknown>(KEY, "full").then((v) => { if (live && isLevel(v)) setLevelState(v); }).catch(console.error);
    return () => { live = false; };
  }, []);

  useLayoutEffect(() => { document.documentElement.dataset.motion = level; }, [level]);

  const setLevel = useCallback((l: MotionLevel) => {
    setLevelState(l);
    setSetting(KEY, l).catch(console.error);
  }, []);

  return (
    <MotionLevelContext.Provider value={{ level, setLevel }}>
      <MotionConfig
        reducedMotion={level === "full" ? "user" : "always"}
        transition={level === "off" ? { duration: 0 } : spring.default}
      >
        {children}
      </MotionConfig>
    </MotionLevelContext.Provider>
  );
}
