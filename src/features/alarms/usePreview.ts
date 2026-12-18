import { useCallback, useEffect, useRef, useState } from "react";
import { soundPlay, soundStop } from "../../lib/native";

/** Dispatched by AlarmHost when an alarm starts ringing, so previews forget they own the audio. */
export const ALARM_RINGING = "noir:alarm-ringing";

/** One-shot sound preview with play/stop state. Built-ins are short; files are assumed playing until stopped. */
export function usePreview() {
  const [playing, setPlaying] = useState<string | null>(null);
  const playingRef = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const set = (v: string | null) => {
    playingRef.current = v;
    setPlaying(v);
  };

  const stop = useCallback(() => {
    window.clearTimeout(timer.current);
    if (playingRef.current) soundStop().catch(() => {});
    set(null);
  }, []);

  const toggle = useCallback((source: string) => {
    window.clearTimeout(timer.current);
    if (playingRef.current === source) {
      soundStop().catch(() => {});
      set(null);
      return;
    }
    soundPlay(source, false).catch((e) => console.error("[alarms] preview failed", e));
    set(source);
    timer.current = window.setTimeout(() => set(null), source.startsWith("builtin:") ? 3400 : 20000);
  }, []);

  useEffect(() => {
    const forget = () => {
      window.clearTimeout(timer.current);
      set(null);
    };
    window.addEventListener(ALARM_RINGING, forget);
    return () => {
      window.removeEventListener(ALARM_RINGING, forget);
      window.clearTimeout(timer.current);
      if (playingRef.current) soundStop().catch(() => {});
    };
  }, []);

  return { playing, toggle, stop };
}
