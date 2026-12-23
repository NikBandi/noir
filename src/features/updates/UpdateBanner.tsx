import { useEffect, useState } from "react";
import { Button, Modal } from "../../components/ui";
import { dismissUpdate, downloadAndInstall, startUpdateScheduler, useUpdateState } from "./updateService";
import s from "./Updates.module.css";

/** Mount once (App.tsx). Runs the background checker and shows a small corner toast when an update is ready. */
export function UpdateBanner() {
  const { status, dismissed } = useUpdateState();
  const [notesOpen, setNotesOpen] = useState(false);
  useEffect(() => startUpdateScheduler(), []);

  if (status.kind === "available" && dismissed !== status.version) {
    return (
      <div className={s.banner} role="status" aria-live="polite">
        <div className={s.title}>Update available — v{status.version}</div>
        {status.error && <div className={s.error} role="alert">{status.error.replace(/\.$/, "")}. Try again.</div>}
        {status.notes && <button type="button" className={s.link} onClick={() => setNotesOpen(true)}>Release notes</button>}
        <div className={s.actions}>
          <Button size="sm" variant="ghost" onClick={dismissUpdate}>Later</Button>
          <Button size="sm" variant="primary" onClick={() => void downloadAndInstall()}>{status.error ? "Retry" : "Update & restart"}</Button>
        </div>
        <Modal open={notesOpen} onClose={() => setNotesOpen(false)} title={`What's new in v${status.version}`}>
          <pre className={s.notes}>{status.notes}</pre>
        </Modal>
      </div>
    );
  }
  if (status.kind === "downloading" || status.kind === "installing") {
    const pct = status.kind === "downloading" ? status.percent : 100;
    return (
      <div className={s.banner} role="status" aria-live="polite">
        <div className={s.title}>{status.kind === "installing" ? `Installing v${status.version}…` : `Downloading v${status.version}${pct !== null ? ` — ${pct}%` : "…"}`}</div>
        <div className={s.bar}><div className={s.barFill} style={{ width: `${pct ?? 5}%` }} /></div>
      </div>
    );
  }
  return null;
}
