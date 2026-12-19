import { setSmoothCaret, useSmoothCaretEnabled } from "../../components/caret";
import { cx } from "../../components/ui";
import s from "./Settings.module.css";

/** Settings > Editor: the gliding "Smooth caret" toggle (editor.smoothCaret). */
export function EditorSetting() {
  const on = useSmoothCaretEnabled();
  return (
    <div className={s.row}>
      <div className={s.rowText}>
        <div className={s.rowLabel}>Smooth caret</div>
        <div className={s.rowHint}>The text cursor glides to its new position as you type, in notes and text fields.</div>
      </div>
      <div className={s.rowControl}>
        <button type="button" role="switch" aria-checked={on} aria-label="Smooth caret"
          className={cx(s.switch, on && s.switchOn)} onClick={() => setSmoothCaret(!on)}>
          <span className={s.knob} />
        </button>
      </div>
    </div>
  );
}
