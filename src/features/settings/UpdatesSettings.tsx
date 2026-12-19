import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Button, cx } from "../../components/ui";
import { getSetting, setSetting } from "../../lib/settings";
import { AUTO_CHECK_KEY, checkForUpdates, downloadAndInstall, useUpdateState, type UpdateStatus } from "../updates/updateService";
import u from "../updates/Updates.module.css";
import s from "./Settings.module.css";

function statusText(st: UpdateStatus): string {
  switch (st.kind) {
    case "idle": return "";
    case "checking": return "Checking…";
    case "upToDate": return "You're up to date.";
    case "available": return `Update available — v${st.version}`;
    case "downloading": return st.percent === null ? "Downloading…" : `Downloading… ${st.percent}%`;
    case "installing": return "Installing…";
    case "error": return st.message;
  }
}

export function UpdatesSettings() {
  const { status, lastChecked } = useUpdateState();
  const [version, setVersion] = useState("");
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
    getSetting<boolean>(AUTO_CHECK_KEY, true).then(setAuto).catch(() => {});
  }, []);
  const toggleAuto = () => { const v = !auto; setAuto(v); void setSetting(AUTO_CHECK_KEY, v); };
  const busy = status.kind === "checking" || status.kind === "downloading" || status.kind === "installing";

  return (
    <>
      <div className={s.row}>
        <div className={s.rowText}>
          <div className={s.rowLabel}>Noir {version ? `v${version}` : ""}</div>
          <div className={s.rowHint} aria-live="polite">
            {statusText(status) || (lastChecked ? `Last checked ${new Date(lastChecked).toLocaleString()}` : "Not checked yet")}
            {statusText(status) && lastChecked ? ` · Last checked ${new Date(lastChecked).toLocaleString()}` : ""}
          </div>
        </div>
        <div className={cx(s.rowControl, u.inline)}>
          {status.kind === "available" && (
            <Button size="sm" variant="primary" onClick={() => void downloadAndInstall()}>Update &amp; restart</Button>
          )}
          <Button size="sm" disabled={busy} onClick={() => void checkForUpdates({ manual: true })}>
            {status.kind === "checking" ? "Checking…" : "Check for updates"}
          </Button>
        </div>
      </div>
      <div className={s.row}>
        <div className={s.rowText}>
          <div className={s.rowLabel}>Automatically check for updates</div>
          <div className={s.rowHint}>Checks shortly after launch and every 6 hours.</div>
        </div>
        <div className={s.rowControl}>
          <button type="button" role="switch" aria-checked={auto} aria-label="Automatically check for updates"
            className={cx(s.switch, auto && s.switchOn)} onClick={toggleAuto}>
            <span className={s.knob} />
          </button>
        </div>
      </div>
    </>
  );
}
