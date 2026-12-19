import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { dur, ease, spring } from "../../lib/motion";
import { Bell, BellOff, Link2, Plus, SquarePen, Trash2 } from "lucide-react";
import { contextActions, separator, toast as undoToast, type MenuItem } from "../../app/contextMenu";
import { Button, EmptyState, Page, cx } from "../../components/ui";
import { BellToggle, RubberSegment } from "../../components/reactbits";
import { getSetting, setSetting } from "../../lib/settings";
import { useAutostart } from "../../lib/autostart";
import {
  ALARMS_CHANGED, SOUNDS_CHANGED, deleteAlarm, displayTime, listAlarms, listSounds, nextFireTime, repeatSummary,
  restoreAlarm, ringsIn, saveAlarm, soundName, todoTitles, type Alarm, type AlarmInput, type SoundOption,
} from "./api";
import { AlarmEditor } from "./AlarmEditor";
import { AlarmsMinimal } from "./AlarmsMinimal";
import s from "./alarms.module.css";

type AlarmView = "cards" | "minimal";
const VIEWS: { value: AlarmView; label: string }[] = [{ value: "cards", label: "Cards" }, { value: "minimal", label: "Minimal" }];

export function AlarmsPage() {
  const [view, setViewState] = useState<AlarmView | null>(null);
  const [alarms, setAlarms] = useState<Alarm[] | null>(null);
  const [sounds, setSounds] = useState<SoundOption[]>([]);
  const [todos, setTodos] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Alarm | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [, setTick] = useState(0);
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
    void getSetting<AlarmView>("alarms.view", "minimal")
      .then((v) => setViewState(VIEWS.some((x) => x.value === v) ? v : "minimal"))
      .catch(() => setViewState("minimal"));
  }, []);
  const setView = (v: AlarmView) => { setViewState(v); void setSetting("alarms.view", v); };

  useEffect(() => {
    void load();
    window.addEventListener(ALARMS_CHANGED, load);
    window.addEventListener(SOUNDS_CHANGED, load);
    // Keep "next alarm" fresh.
    const iv = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => {
      window.removeEventListener(ALARMS_CHANGED, load);
      window.removeEventListener(SOUNDS_CHANGED, load);
      window.clearInterval(iv);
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

  const next = (alarms ?? [])
    .map((a) => ({ a, at: nextFireTime(a) }))
    .filter((x): x is { a: Alarm; at: number } => x.at !== null)
    .sort((x, y) => x.at - y.at)[0];
  const subtitle = next
    ? `Next: ${displayTime(next.a.time).clock} ${displayTime(next.a.time).meridiem} · ${ringsIn(next.at).replace("Rings in", "in")}`
    : alarms && alarms.length > 0 ? "No alarms on" : undefined;

  return (
    <Page
      title="Alarms"
      subtitle={subtitle}
      actions={
        <div className={s.headerActions}>
          {view && <RubberSegment size="sm" value={view} onChange={setView} label="View" options={VIEWS} />}
          <Button variant="primary" onClick={() => openEditor(null)}><Plus size={16} /> New alarm</Button>
        </div>
      }
    >
      {autostart === false && (alarms ?? []).some((a) => a.enabled) && (
        <div className={s.startHint}>
          <span>Alarms only ring while Noir is running.</span>
          <Button size="sm" variant="ghost" onClick={() => void setAutostart(true)}>Start Noir with Windows</Button>
        </div>
      )}

      {view === "minimal" && alarms && (
        <AlarmsMinimal alarms={alarms} sounds={sounds} todos={todos} onOpen={openEditor}
          onToggle={(a, v) => void toggle(a, v)} onDelete={(a) => void remove(a)} menu={alarmMenu} />
      )}

      {view === "cards" && alarms && alarms.length === 0 && (
        <EmptyState title="No alarms yet">
          Nothing here yet. Enjoy the quiet, or set one for a gentle nudge later.
          <div style={{ marginTop: "var(--space-4)" }}>
            <Button onClick={() => openEditor(null)}><Plus size={16} /> New alarm</Button>
          </div>
        </EmptyState>
      )}

      {view === "cards" && <div className={s.list}>
        <AnimatePresence initial={false} mode="popLayout">
          {(alarms ?? []).map((a) => {
            const t = displayTime(a.time);
            const todo = a.todoId ? todos[a.todoId] : undefined;
            return (
              <motion.div
                key={a.id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, transition: { duration: dur.quick, ease: ease.out } }}
                transition={spring.snappy}
              >
                <div
                  role="button"
                  tabIndex={0}
                  className={cx(s.card, !a.enabled && s.cardOff)}
                  onClick={() => openEditor(a)}
                  {...contextActions(() => alarmMenu(a))}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openEditor(a); } }}
                  aria-label={`Edit alarm ${t.clock} ${t.meridiem}${a.label ? `, ${a.label}` : ""}`}
                >
                  <div className={s.time}>{t.clock}<span className={s.meridiem}>{t.meridiem}</span></div>
                  <div className={s.meta}>
                    <span className={cx(s.label, !a.label && s.labelEmpty)}>{a.label || "Alarm"}</span>
                    <span className={s.sub}>{repeatSummary(a)} · {soundName(a.sound, sounds)}</span>
                    {a.todoId && (
                      <span className={s.todoLink} title="Linked todo">
                        <Link2 /> <span>{todo ?? "Linked todo"}</span>
                      </span>
                    )}
                  </div>
                  <div className={s.toggle} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <BellToggle checked={a.enabled} onChange={(v) => void toggle(a, v)} label={a.enabled ? "Turn alarm off" : "Turn alarm on"} size={24} />
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>}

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
