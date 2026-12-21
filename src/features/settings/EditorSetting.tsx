import {
  setCaretSmoothness, setSmoothCaret, useCaretSmoothness, useSmoothCaretEnabled, type CaretSmoothness,
} from "../../components/caret";
import { RubberSegment } from "../../components/reactbits";
import { cx } from "../../components/ui";
import { setAutoHideToolbar, useAutoHideToolbar } from "../notes/toolbarSetting";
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
  const autoHide = useAutoHideToolbar();
  return (
    <>
      <SettingRow id="smooth-caret">
          <button type="button" role="switch" aria-checked={on} aria-label="Smooth caret"
            className={cx(s.switch, on && s.switchOn)} onClick={() => setSmoothCaret(!on)}>
            <span className={s.knob} />
          </button>
      </SettingRow>
      {(on || searching) && (
        <SettingRow id="caret-smoothness">
          <RubberSegment label="Caret smoothness" size="sm" options={SMOOTHNESS} value={smoothness} onChange={setCaretSmoothness} />
        </SettingRow>
      )}
      <SettingRow id="toolbar-autohide">
          <button type="button" role="switch" aria-checked={autoHide} aria-label="Auto-hide formatting bar"
            className={cx(s.switch, autoHide && s.switchOn)} onClick={() => setAutoHideToolbar(!autoHide)}>
            <span className={s.knob} />
          </button>
      </SettingRow>
    </>
  );
}
