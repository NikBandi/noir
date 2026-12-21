/**
 * Asks before quitting (tray Quit or closing the window) when an enabled alarm rings within 24 h,
 * since nothing rings while Noir is closed. Registered with lib/quitGuard (run by FocusContext).
 */
import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button, Modal } from "../../components/ui";
import { alarmsSnoozed, quitDefer } from "../../lib/native";
import { registerQuitGuard } from "../../lib/quitGuard";
import { displayTime, listAlarms, nextFireTime } from "./api";
import s from "./alarms.module.css";

const DAY_MS = 24 * 60 * 60_000;

export function QuitGuard() {
  const [ask, setAsk] = useState<{ count: number; next: string } | null>(null);
  const answer = useRef<((v: boolean) => void) | null>(null);

  useEffect(() => registerQuitGuard(async () => {
    const from = new Date();
    const [alarms, snoozed] = await Promise.all([listAlarms(), alarmsSnoozed().catch(() => [] as number[])]);
    const upcoming = [
      ...alarms.map((a) => nextFireTime(a, from)),
      ...snoozed, // snoozes don't ring while Noir is closed either
    ]
      .filter((at): at is number => at !== null && at - from.getTime() <= DAY_MS)
      .sort((x, y) => x - y);
    if (upcoming.length === 0) return true;
    await quitDefer();
    answer.current?.(false); // an older, unanswered ask
    const w = getCurrentWindow();
    await w.show().then(() => w.unminimize()).then(() => w.setFocus()).catch(() => {});
    const n = new Date(upcoming[0]);
    const t = displayTime(`${String(n.getHours()).padStart(2, "0")}:${String(n.getMinutes()).padStart(2, "0")}`);
    setAsk({ count: upcoming.length, next: `${t.clock} ${t.meridiem}` });
    return new Promise<boolean>((resolve) => { answer.current = resolve; });
  }), []);

  const reply = (v: boolean) => {
    setAsk(null);
    answer.current?.(v);
    answer.current = null;
  };

  return (
    <Modal open={!!ask} onClose={() => reply(false)} title="Quit Noir?"
      footer={<>
        <Button variant="ghost" autoFocus onClick={() => reply(false)}>Keep Noir running</Button>
        <Button variant="primary" onClick={() => reply(true)}>Quit anyway</Button>
      </>}>
      <p className={s.confirmBody}>
        You have {ask?.count} alarm{ask?.count === 1 ? "" : "s"} set (next: {ask?.next}). They won’t ring while Noir is closed. Quit anyway?
      </p>
    </Modal>
  );
}
