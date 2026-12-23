/**
 * Mounted once in App. On boot it syncs alarms to Rust, then listens for "alarm-fired"
 * and renders the full-screen ringing overlay (Snooze / Dismiss). Several alarms queue up.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { dur, ease, spring, useReduceMotion } from "../../lib/motion";
import { BellRing } from "lucide-react";
import { Button } from "../../components/ui";
import { alarmDismiss, alarmSnooze, onAlarmFired, soundPlay, soundStop, type AlarmDto } from "../../lib/native";
import { disableAlarm, disableMissedOneOffs, displayTime, syncAlarms } from "./api";
import { ALARM_RINGING } from "./usePreview";
import { MissedNotice } from "./MissedNotice";
import { QuitGuard } from "./QuitGuard";
import s from "./alarms.module.css";

export function AlarmHost() {
  const [queue, setQueue] = useState<AlarmDto[]>([]);
  const queueRef = useRef<AlarmDto[]>([]);
  const busy = useRef(false);
  const dismissRef = useRef<HTMLButtonElement>(null);
  const reduce = useReduceMotion();

  const update = (next: AlarmDto[]) => {
    queueRef.current = next;
    setQueue(next);
  };

  useEffect(() => {
    // Sync first, so Rust sees one-offs that came due while Noir was closed and reports them as missed;
    // only then switch those one-offs off and sync again.
    void syncAlarms()
      .catch((e) => console.error("[alarms] initial sync failed", e))
      .then(() => disableMissedOneOffs())
      .catch((e) => console.error("[alarms] missed one-off cleanup failed", e))
      .finally(() => void syncAlarms());
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    onAlarmFired((a) => {
      window.dispatchEvent(new Event(ALARM_RINGING));
      // Rust plays the newest alarm's sound; the overlay shows the oldest first.
      const rest = queueRef.current.filter((q) => q.id !== a.id);
      update([...rest, a]);
      if (a.repeatDays.length === 0) void disableAlarm(a.id).catch((e) => console.error("[alarms] disable failed", e));
    })
      .then((u) => {
        if (cancelled) u();
        else unlisten = u;
      })
      .catch((e) => console.error("[alarms] cannot listen for alarms", e));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const current = queue[0];

  useEffect(() => {
    if (current) dismissRef.current?.focus();
  }, [current?.id]);

  const advance = useCallback(async (action: (a: AlarmDto) => Promise<void>) => {
    const a = queueRef.current[0];
    if (!a || busy.current) return;
    busy.current = true;
    try {
      await action(a).catch((e) => console.error("[alarms] action failed", e));
      const rest = queueRef.current.filter((q) => q.id !== a.id);
      update(rest);
      if (rest.length > 0) await soundPlay(rest[0].sound, true).catch(() => {});
      else await soundStop().catch(() => {});
    } finally {
      busy.current = false;
    }
  }, []);

  const dismiss = () => advance((a) => alarmDismiss(a.id));
  const snooze = () => advance((a) => alarmSnooze(a.id, a.snoozeMin));

  const t = current ? displayTime(current.time) : null;

  return (
    <>
    <MissedNotice />
    <QuitGuard />
    <AnimatePresence>
      {current && t && (
        <motion.div
          key="alarm-overlay"
          className={s.overlay}
          role="alertdialog"
          aria-modal="true"
          aria-label={`Alarm ${t.clock} ${t.meridiem}${current.label ? `, ${current.label}` : ""}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: dur.quick, ease: ease.out } }}
          transition={{ duration: dur.panel, ease: ease.out }}
        >
          <motion.div
            animate={reduce ? { rotate: 0 } : { rotate: [0, -14, 12, -8, 6, 0] }}
            transition={{ duration: 1.1, repeat: Infinity, repeatDelay: 0.9 }}
          >
            <BellRing className={s.ringIcon} />
          </motion.div>
          <motion.div
            key={current.id}
            className={s.bigTime}
            initial={reduce ? { opacity: 0 } : { scale: 0.92, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={spring.momentum}
          >
            {t.clock}<span className={s.bigMeridiem}>{t.meridiem}</span>
          </motion.div>
          {current.label && <div className={s.ringLabel}>{current.label}</div>}
          <div className={s.ringActions}>
            <Button ref={dismissRef} variant="primary" className={s.dismiss} onClick={dismiss}>Dismiss</Button>
            <Button variant="outline" className={s.snooze} onClick={snooze}>Snooze {current.snoozeMin} min</Button>
            {queue.length > 1 && <div className={s.queue}>{queue.length - 1} more alarm{queue.length > 2 ? "s" : ""} waiting</div>}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
    </>
  );
}
