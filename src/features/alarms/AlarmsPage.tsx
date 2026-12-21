import { useCallback, useEffect, useRef, useState } from "react";
import { useNow } from "../../lib/clock";
import { useShortcut } from "../../app/shortcuts";
import { AnimatePresence, motion } from "motion/react";
import { spring } from "../../lib/motion";
import { Bell, BellOff, SquarePen, Trash2 } from "lucide-react";
import { separator, toast as undoToast, type MenuItem } from "../../app/contextMenu";
import { Button, Page } from "../../components/ui";
import { useAutostart } from "../../lib/autostart";
import { alarmDismiss } from "../../lib/native";
import {
  ALARMS_CHANGED, SOUNDS_CHANGED, deleteAlarm, displayTime, listAlarms, listSounds, nextFireTime,
  isPassedOneOff, restoreAlarm, ringsIn, saveAlarm, todoTitles, type Alarm, type AlarmInput, type SoundOption,
} from "./api";
import { AlarmEditor } from "./AlarmEditor";
import { AlarmsMinimal } from "./AlarmsMinimal";
import s from "./alarms.module.css";


export function AlarmsPage() {
  const [alarms, setAlarms] = useState<Alarm[] | null>(null);
  const [sounds, setSounds] = useState<SoundOption[]>([]);
  const [todos, setTodos] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Alarm | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  useNow(30_000); // keeps "Next: … · in 8h" and the row order fresh
  const [autostart, setAutostart] = useAutostart();

  const load = useCallback(async () => {
    try {
      const [list, snd] = await Promise.all([listAlarms(), listSounds()]);
      setAlarms(list);
      setSounds(snd);
      const ids = [...new Set(list.map((a) => a.todoId).filter((x): x is string => !!x))];
      setTodos(await todoTitles(ids));
    } catch (e) {
      console.error("[alarms] load failed", e);
      setAlarms((cur) => cur ?? []);
    }
  }, []);


  useEffect(() => {
    void load();
    window.addEventListener(ALARMS_CHANGED, load);
    window.addEventListener(SOUNDS_CHANGED, load);
    return () => {
      window.removeEventListener(ALARMS_CHANGED, load);
      window.removeEventListener(SOUNDS_CHANGED, load);
      window.clearTimeout(toastTimer.current);
    };
  }, [load]);

  const showToast = (msg: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  };

  const announce = (a: Alarm) => {
    const at = nextFireTime(a);
    if (at !== null) showToast(ringsIn(at));
  };

  const openEditor = (a: Alarm | null) => {
    setEditing(a);
    setEditorOpen(true);
  };

  useShortcut({
    id: "alarms.new", keys: "Mod+N N", label: "New alarm", group: "Alarms", scope: "alarms", allowInInputs: false,
    run: () => openEditor(null),
  });

  const onSave = async (input: AlarmInput) => {
    const saved = await saveAlarm(input);
    setEditorOpen(false);
    announce(saved);
  };

  const onDelete = async (id: string) => {
    setEditorOpen(false);
    const a = alarms?.find((x) => x.id === id);
    if (a) await remove(a);
    else await deleteAlarm(id);
  };

  const toggle = async (a: Alarm, enabled: boolean) => {
    setAlarms((cur) => cur?.map((x) => (x.id === a.id ? { ...x, enabled } : x)) ?? cur);
    try {
      const saved = await saveAlarm({ ...a, enabled });
      if (enabled) announce(saved);
      // Switching off also cancels a pending snooze (Rust keeps one-off snoozes through sync).
      else await alarmDismiss(a.id).catch(() => {});
    } catch (e) {
      console.error("[alarms] toggle failed", e);
      void load();
    }
  };

  const remove = async (a: Alarm) => {
    setAlarms((cur) => cur?.filter((x) => x.id !== a.id) ?? cur);
    await deleteAlarm(a.id);
    const t = displayTime(a.time);
    // Deletes are soft, so undo just brings the row back (same id, same settings).
    undoToast(`Deleted ${a.label || "alarm"} · ${t.clock} ${t.meridiem}`, { undo: () => { void restoreAlarm(a.id); } });
  };

  const alarmMenu = (a: Alarm): MenuItem[] => [
    { label: a.enabled ? "Turn off" : "Turn on", icon: a.enabled ? <BellOff /> : <Bell />, onSelect: () => toggle(a, !a.enabled) },
    { label: "Edit", icon: <SquarePen />, shortcut: "Enter", onSelect: () => openEditor(a) },
    separator,
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => remove(a) },
  ];


  // Upcoming first (soonest ring on top), then switched-off ones, then one-offs whose time has passed.
  const nowMs = Date.now();
  const rank = (a: Alarm) => {
    const next = nextFireTime(a, new Date(nowMs));
    if (next !== null) return next;
    return isPassedOneOff(a, nowMs) ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1;
  };
  const sorted = alarms ? [...alarms].sort((x, y) => rank(x) - rank(y)) : null;
  const next = sorted?.map((a) => ({ a, at: nextFireTime(a, new Date(nowMs)) })).find((x) => x.at !== null);

  return (
    <Page title="Alarms">
      {autostart === false && (alarms ?? []).some((a) => a.enabled) && (
        <div className={s.startHint}>
          <span>Alarms only ring while Noir is running.</span>
          <Button size="sm" variant="ghost" onClick={() => void setAutostart(true)}>Start Noir with Windows</Button>
        </div>
      )}

      {sorted && sorted.length > 0 && (
        <p className={s.status} aria-live="polite">
          {next && next.at !== null
            ? <>Next: <strong>{displayTime(next.a.time).clock} {displayTime(next.a.time).meridiem}</strong> · {ringsIn(next.at, nowMs).replace("Rings in", "in")}</>
            : "No alarms on"}
        </p>
      )}

      {sorted && (
        <AlarmsMinimal alarms={sorted} sounds={sounds} todos={todos} onOpen={openEditor}
          onToggle={(a, v) => void toggle(a, v)} onDelete={(a) => void remove(a)} menu={alarmMenu} />
      )}

      <AlarmEditor open={editorOpen} alarm={editing} onClose={() => setEditorOpen(false)} onSave={onSave} onDelete={onDelete} />

      <AnimatePresence>
        {toast && (
          <motion.div
            key="toast"
            className={s.toast}
            role="status"
            initial={{ opacity: 0, y: 12, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 12, x: "-50%" }}
            transition={spring.snappy}
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </Page>
  );
}
