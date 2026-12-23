import { cx } from "../../components/ui";
import { setSidebarCompact, useSidebarCompact } from "../../shell/sidebarMode";
import { Highlight, settingMatches, useSettingsQuery } from "./search";
import { Switch } from "./SettingsPage";
import s from "./Settings.module.css";

export const SIDEBAR_COMPACT_LABEL = "Compact sidebar";
export const SIDEBAR_COMPACT_HINT = "Show icons only when the sidebar is open";

/** The "Compact sidebar" switch alone (open sidebar = icon rail). */
export function SidebarCompactSwitch() {
  const compact = useSidebarCompact();
  return <Switch checked={compact} onChange={setSidebarCompact} label={SIDEBAR_COMPACT_LABEL} />;
}

/** Full settings row (label + hint + switch), searchable under the "sidebar-mode" id. Render it bare, not inside SettingRow. */
export function SidebarModeSetting() {
  const q = useSettingsQuery();
  if (!settingMatches("sidebar-mode", q)) return null;
  return (
    <div className={s.row} id="setting-sidebar-mode">
      <div className={s.rowText}>
        <div className={s.rowLabel}><Highlight text={SIDEBAR_COMPACT_LABEL} /></div>
        <div className={s.rowHint}>{SIDEBAR_COMPACT_HINT}</div>
      </div>
      <div className={cx(s.rowControl)}>
        <SidebarCompactSwitch />
      </div>
    </div>
  );
}
