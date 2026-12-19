import {
  setCaretSmoothness, setSmoothCaret, useCaretSmoothness, useSmoothCaretEnabled, type CaretSmoothness,
} from "../../components/caret";
import { RubberSegment } from "../../components/reactbits";
import { cx } from "../../components/ui";
import { SettingRow, useSettingsQuery } from "./search";
import s from "./Settings.module.css";

const SMOOTHNESS: { value: CaretSmoothness; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "subtle", label: "Subtle" },
  { value: "smooth", label: "Smooth" },
  { value: "floaty", label: "Floaty" },
];

/** Settings > Editor: the gliding "Smooth caret" toggle (editor.smoothCaret) and its feel (editor.caretSmoothness). */
export function EditorSetting() {
  const on = useSmoothCaretEnabled();
  const smoothness = useCaretSmoothness();
  const searching = !!useSettingsQuery();
  return (
    <>
      <SettingRow id="smooth-caret" hint="The text cursor glides to its new position as you type, in notes and text fields.">
          <button type="button" role="switch" aria-checked={on} aria-label="Smooth caret"
            className={cx(s.switch, on && s.switchOn)} onClick={() => setSmoothCaret(!on)}>
            <span className={s.knob} />
          </button>
      </SettingRow>
      {(on || searching) && (
        <SettingRow id="caret-smoothness" hint="How much the caret trails behind as it glides. Off moves it instantly.">
          <RubberSegment label="Caret smoothness" size="sm" options={SMOOTHNESS} value={smoothness} onChange={setCaretSmoothness} />
        </SettingRow>
      )}
    </>
  );
}
