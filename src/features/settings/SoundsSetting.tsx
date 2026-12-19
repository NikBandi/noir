import { Play } from "lucide-react";
import { cx } from "../../components/ui";
import { setSfxEnabled, setSfxVolume, sfx, useSfxEnabled, useSfxVolume, type SfxName } from "../../lib/sfx";
import { Highlight, SettingRow, settingMatches, useSettingsQuery } from "./search";
import s from "./Settings.module.css";

const PREVIEWS: { name: SfxName; label: string }[] = [
  { name: "tick", label: "Complete" },
  { name: "pop", label: "Add" },
  { name: "whoosh", label: "Delete" },
  { name: "chime", label: "Session end" },
];

/** Settings > Sounds: quiet lofi UI sounds (sfx.enabled, default off) and their volume (sfx.volume). */
export function SoundsSetting() {
  const on = useSfxEnabled();
  const volume = useSfxVolume();
  const q = useSettingsQuery();
  return (
    <>
      <SettingRow id="sfx-enabled" hint="Soft, warm sounds when you complete, add or delete things, and a gentle chime when a focus session ends. Alarms are unaffected.">
          <button type="button" role="switch" aria-checked={on} aria-label="UI sounds (lofi)"
            className={cx(s.switch, on && s.switchOn)} onClick={() => setSfxEnabled(!on)}>
            <span className={s.knob} />
          </button>
      </SettingRow>
      {(on || !!q) && settingMatches("sfx-volume", q) && (
        <div className={s.row} id="setting-sfx-volume">
          <div className={s.rowText}>
            <div className={s.rowLabel}><Highlight text="UI sound volume" /></div>
            <div className={s.sfxPreviews}>
              {PREVIEWS.map((p) => (
                <button key={p.name} type="button" className={cx(s.typeBtn, "m-press")} onClick={() => sfx(p.name, { force: true })}
                  aria-label={`Preview ${p.label.toLowerCase()} sound`}>
                  <Play size={11} /> {p.label}
                </button>
              ))}
            </div>
          </div>
          <div className={s.rowControl}>
            <input type="range" className={s.sfxVolume} min={0} max={1} step={0.05} value={volume} aria-label="UI sound volume"
              onChange={(e) => setSfxVolume(Number(e.target.value))}
              onPointerUp={() => sfx("tick", { force: true })}
              onKeyUp={() => sfx("tick", { force: true })} />
          </div>
        </div>
      )}
    </>
  );
}
