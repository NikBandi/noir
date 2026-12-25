import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Pause, Play, Plus, Trash2 } from "lucide-react";
import { Button, Field, IconButton, Input, Modal, cx } from "../../components/ui";
import { RubberSegment, TimeWheel, WheelPicker, type TimeValue } from "../../components/reactbits";
import { DEFAULT_SOUND, SOUNDS_CHANGED, importSound, listSounds, type Alarm, type AlarmInput, type SoundOption } from "./api";
import { usePreview } from "./usePreview";
import s from "./alarms.module.css";

type Preset = "once" | "daily" | "weekdays" | "custom";
const PRESETS: { value: Preset; label: string }[] = [
  { value: "once", label: "Once" },
  { value: "daily", label: "Daily" },
  { value: "weekdays", label: "Weekdays" },
  { value: "custom", label: "Custom" },
];
const WEEKDAYS = [1, 2, 3, 4, 5];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SNOOZE_STEPS = [1, 2, 3, 5, 9, 10, 15, 20, 30];

function presetOf(days: number[]): Preset {
  if (days.length === 0) return "once";
  if (days.length === 7) return "daily";
  if (days.length === 5 && WEEKDAYS.every((d) => days.includes(d))) return "weekdays";
  return "custom";
}

function toTimeValue(time: string): TimeValue {
  const [h, m] = time.split(":").map(Number);
  return { hours: h || 0, minutes: m || 0 };
}
const fromTimeValue = (v: TimeValue) => `${String(v.hours).padStart(2, "0")}:${String(v.minutes).padStart(2, "0")}`;

function defaultTime(): string {
  const d = new Date();
  return `${String((d.getHours() + 1) % 24).padStart(2, "0")}:00`;
}

export interface AlarmEditorProps {
  open: boolean;
  /** Alarm being edited; null creates a new one. */
  alarm: Alarm | null;
  onClose: () => void;
  onSave: (input: AlarmInput) => Promise<void>;
  /** Deletes right away; the page offers an undo toast. */
  onDelete: (id: string) => Promise<void>;
}

export function AlarmEditor({ open, alarm, onClose, onSave, onDelete }: AlarmEditorProps) {
  const [time, setTime] = useState<TimeValue>(toTimeValue(defaultTime()));
  const [label, setLabel] = useState("");
  const [preset, setPreset] = useState<Preset>("once");
  const [customDays, setCustomDays] = useState<number[]>([]);
  const [sound, setSound] = useState(DEFAULT_SOUND);
  const [snoozeMin, setSnoozeMin] = useState(9);
  const [sounds, setSounds] = useState<SoundOption[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = usePreview();

  // Reset the form whenever the editor opens, before it paints: a passive effect showed the previous alarm's
  // repeat/days for one frame, then the segment and days row jumped into place.
  useLayoutEffect(() => {
    if (!open) return;
    setTime(toTimeValue(alarm?.time ?? defaultTime()));
    setLabel(alarm?.label ?? "");
    const p = presetOf(alarm?.repeatDays ?? []);
    setPreset(p);
    setCustomDays(p === "custom" ? alarm!.repeatDays : []);
    setSound(alarm?.sound ?? DEFAULT_SOUND);
    setSnoozeMin(alarm?.snoozeMin ?? 9);
    setError(null);
    setSaving(false);
  }, [open, alarm]);

  useEffect(() => {
    if (!open) return;
    const load = () => listSounds().then(setSounds).catch((e) => console.error("[alarms] sounds", e));
    load();
    window.addEventListener(SOUNDS_CHANGED, load);
    return () => window.removeEventListener(SOUNDS_CHANGED, load);
  }, [open]);

  const snoozeItems = useMemo(
    () => (SNOOZE_STEPS.includes(snoozeMin) ? SNOOZE_STEPS : [...SNOOZE_STEPS, snoozeMin].sort((a, b) => a - b)),
    [snoozeMin],
  );

  // A sound no longer in the library (e.g. deleted) shows as the default. Until the library has loaded,
  // keep the alarm's own sound so an early Save doesn't overwrite it.
  const soundOptions = sounds ?? [];
  const selected = !sounds || soundOptions.some((o) => o.source === sound) ? sound : DEFAULT_SOUND;
  const noDays = preset === "custom" && customDays.length === 0;

  const choosePreset = (p: Preset) => {
    setPreset(p);
    if (p === "custom" && customDays.length === 0) setCustomDays([new Date().getDay()]);
  };

  const toggleDay = (d: number) =>
    setCustomDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort()));

  const close = () => {
    preview.stop();
    onClose();
  };

  const addCustom = async () => {
    setError(null);
    try {
      const added = await importSound();
      if (added) {
        setSounds(await listSounds());
        setSound(added.source);
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const save = async () => {
    if (noDays) return; // custom repeat with no days would silently become a one-off
    const repeatDays = preset === "daily" ? ALL_DAYS : preset === "weekdays" ? WEEKDAYS : preset === "custom" ? customDays : [];
    setSaving(true);
    setError(null);
    try {
      preview.stop();
      await onSave({
        id: alarm?.id,
        time: fromTimeValue(time),
        label: label.trim(),
        repeatDays,
        date: null, // one-off alarms ring at the next occurrence of the chosen time
        sound: selected,
        snoozeMin,
        enabled: true,
      });
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={alarm ? "Edit alarm" : "New alarm"}
      footer={
        <div className={s.footer}>
          {alarm && (
            <Button variant="ghost" onClick={() => { preview.stop(); void onDelete(alarm.id); }}>
              <Trash2 size={16} /> Delete
            </Button>
          )}
          <span className={s.spacer} />
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving || noDays}>Save</Button>
        </div>
      }
    >
      <div className={s.wheel}>
        <TimeWheel value={time} onChange={setTime} size="lg" />
      </div>

      <Field label="Label">
        <Input value={label} placeholder="Wake up" maxLength={80} onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void save(); }} />
      </Field>

      <Field label="Repeat">
        <RubberSegment options={PRESETS} value={preset} onChange={choosePreset} label="Repeat" />
        {preset === "custom" && (
          <div className={s.days} role="group" aria-label="Days">
            {DAY_LETTERS.map((l, d) => (
              <button key={d} type="button" className={s.day} aria-pressed={customDays.includes(d)} aria-label={DAY_NAMES[d]}
                title={DAY_NAMES[d]} onClick={() => toggleDay(d)}>
                {l}
              </button>
            ))}
          </div>
        )}
        {noDays && <div className={s.caption} role="status">Pick a day, or choose Once.</div>}
      </Field>

      <Field label="Sound">
        <div className={s.sounds} role="radiogroup" aria-label="Sound">
          {soundOptions.map((o) => {
            const on = o.source === selected;
            const playing = preview.playing === o.source;
            return (
              <div key={o.source} className={s.soundRow}>
                <button type="button" role="radio" aria-checked={on} className={s.soundPick} onClick={() => setSound(o.source)}>
                  <span className={s.radio} data-on={on} />
                  <span>{o.name}</span>
                </button>
                <IconButton label={playing ? `Stop ${o.name}` : `Preview ${o.name}`} onClick={() => preview.toggle(o.source)}>
                  {playing ? <Pause size={15} /> : <Play size={15} />}
                </IconButton>
              </div>
            );
          })}
          <button type="button" className={cx(s.addSound)} onClick={addCustom}>
            <Plus /> Add custom sound…
          </button>
        </div>
      </Field>

      <Field label="Snooze">
        <WheelPicker items={snoozeItems} value={snoozeMin} onChange={setSnoozeMin} suffix="min" />
      </Field>

      {error && <div className={s.error} role="alert">{error}</div>}
    </Modal>
  );
}
