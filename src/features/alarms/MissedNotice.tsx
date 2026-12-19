/**
 * Calm notice for alarms whose time passed while Noir was closed or the machine slept (Rust records
 * them; see alarms.rs "Lateness policy"). They never ring late. Re-checked on startup, when Rust
 * reports new ones, and whenever the window regains focus or visibility (e.g. after resume).
 */
import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BellOff } from "lucide-react";
import { Button } from "../../components/ui";
import { dur, ease, spring } from "../../lib/motion";
import { alarmsMissed, alarmsMissedClear, onAlarmsMissed, type MissedAlarm } from "../../lib/native";
import { disableAlarm, displayTime } from "./api";
import s from "./alarms.module.css";

const SHOWN = 3;

function describe(m: MissedAlarm): string {
  const d = new Date(m.atMs);
  const t = displayTime(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
  return `${t.clock} ${t.meridiem}${m.alarm.label.trim() ? ` ${m.alarm.label.trim()}` : ""}`;
}

export function MissedNotice() {
  const [missed, setMissed] = useState<MissedAlarm[]>([]);

  const refresh = useCallback(() => {
    alarmsMissed()
      .then((list) => {
        setMissed(list);
        // A missed one-off is done: switch it off like a rung one (recurring ones keep their schedule).
        for (const m of list) {
          if (m.alarm.repeatDays.length === 0) void disableAlarm(m.alarm.id).catch(() => {});
        }
      })
      .catch((e) => console.error("[alarms] missed check failed", e));
  }, []);

  useEffect(() => {
    refresh();
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    onAlarmsMissed(refresh).then((u) => { if (cancelled) u(); else unlisten = u; }).catch(() => {});
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      unlisten?.();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const dismiss = () => {
    setMissed([]);
    void alarmsMissedClear().catch(() => {});
  };

  const latestFirst = [...missed].sort((a, b) => b.atMs - a.atMs);
  return (
    <AnimatePresence>
      {missed.length > 0 && (
        <motion.div key="missed" className={s.missed} role="status" aria-live="polite"
          initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8, transition: { duration: dur.quick, ease: ease.out } }}
          transition={spring.snappy}>
          <div className={s.missedHead}><BellOff size={14} aria-hidden /> Missed while Noir was closed</div>
          <ul className={s.missedList}>
            {latestFirst.slice(0, SHOWN).map((m) => <li key={`${m.alarm.id}-${m.atMs}`}>{describe(m)}</li>)}
            {missed.length > SHOWN && <li className={s.missedMore}>and {missed.length - SHOWN} more</li>}
          </ul>
          <div className={s.missedActions}><Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button></div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
