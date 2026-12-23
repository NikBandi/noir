import { useCallback, useEffect, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { Button, Modal, cx } from "../../components/ui";
import {
  backupDefaultDir, backupNow, getBackupDir, getBackupEnabled, listBackups, openBackupDir, restoreBackup,
  setBackupDir, setBackupEnabled, takeRestoreResult, cancelRestore, type BackupInfo,
} from "../../lib/backup";
import { formatBackupSize, parseRestoreResult, reasonLabel } from "../../lib/backupFormat";
import { Collapse, Highlight, SETTINGS_INDEX, settingMatches, useSettingsQuery, type SettingId } from "./search";
import s from "./Settings.module.css";
import b from "./BackupSettings.module.css";

/** SettingRow with a hint line under the label (folder path, schedule). */
function Row({ id, hint, children }: { id: SettingId; hint?: ReactNode; children: ReactNode }) {
  const q = useSettingsQuery();
  return (
    <Collapse open={settingMatches(id, q)} className={s.rowWrap} clip="moving">
    <div className={s.row} id={`setting-${id}`}>
      <div className={s.rowText}>
        <div className={s.rowLabel}><Highlight text={SETTINGS_INDEX[id].label} /></div>
        {hint && <div className={cx(s.rowHint, b.path)}>{hint}</div>}
      </div>
      <div className={cx(s.rowControl, b.inline)}>{children}</div>
    </div>
    </Collapse>
  );
}

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "Something went wrong.");
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The "Backups" settings section: daily switch, folder, back up now, and restore. */
export function BackupSettings() {
  const q = useSettingsQuery();
  const [enabled, setEnabled] = useState(true);
  const [dir, setDir] = useState<string | null>(null);
  const [defaultDir, setDefaultDir] = useState("");
  const [items, setItems] = useState<BackupInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<BackupInfo | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async (d: string | null) => {
    try { setItems(await listBackups(d)); setError(""); } catch (e) { setItems([]); setError(message(e)); }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [en, d, def] = await Promise.all([getBackupEnabled(), getBackupDir(), backupDefaultDir()]);
        setEnabled(en); setDir(d); setDefaultDir(def);
        await refresh(d);
        const r = parseRestoreResult(await takeRestoreResult());
        if (r?.ok) setNotice(r.createdMs ? `Restored the backup from ${when(r.createdMs)}` : "Restored the backup");
        else if (r) setError(`Couldn't restore the backup: ${r.reason}`);
      } catch (e) { setError(message(e)); }
    })();
  }, [refresh]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  const toggle = () => { const v = !enabled; setEnabled(v); setBackupEnabled(v).catch((e) => { setEnabled(!v); setError(message(e)); }); };
  const changeDir = () => run(async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: dir ?? defaultDir });
    if (typeof picked !== "string") return;
    await listBackups(picked); // validates the folder before saving it
    await setBackupDir(picked); setDir(picked); await refresh(picked);
  });
  const resetDir = () => run(async () => { await setBackupDir(null); setDir(null); await refresh(null); });
  const backUp = () => { setBackingUp(true); return run(async () => { await backupNow(dir, "manual"); await refresh(dir); }).finally(() => setBackingUp(false)); };
  // Once staged, relaunch at once: nothing may write to the database in between. The UI stays locked.
  const restore = async (it: BackupInfo) => {
    setRestoring(true); setBusy(true); setError("");
    try {
      await restoreBackup(dir, it.path);
      await relaunch();
    } catch (e) {
      // Don't leave a restore staged that would swap in on some later start.
      await cancelRestore().catch(() => {});
      setError(message(e)); setRestoring(false); setBusy(false); setConfirm(null);
    }
  };

  const showList = settingMatches("backup-list", q);
  return (
    <div className={cx(restoring && b.locked)} aria-busy={restoring} inert={restoring || undefined}>
      <Row id="backup-auto" hint="Once a day, kept for 7 days and 4 weeks">
        <button type="button" role="switch" aria-checked={enabled} aria-label="Back up automatically"
          className={cx(s.switch, enabled && s.switchOn)} disabled={busy} onClick={toggle}>
          <span className={s.knob} />
        </button>
      </Row>
      <Row id="backup-folder" hint={<span title={dir ?? defaultDir}>{dir ?? defaultDir}</span>}>
        {dir && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void resetDir()}>Reset to default</Button>}
        <Button size="sm" disabled={busy} onClick={() => void changeDir()}>Change…</Button>
        <Button size="sm" disabled={busy} onClick={() => void run(() => openBackupDir(dir))}>Open folder</Button>
      </Row>
      <Row id="backup-now">
        <Button size="sm" disabled={busy} onClick={() => void backUp()}>{backingUp ? "Backing up…" : "Back up now"}</Button>
      </Row>
      {notice && <div className={s.rowHint} role="status">{notice}</div>}
      {error && <div className={b.error} role="alert">{error}</div>}
      <Collapse open={showList} className={s.rowWrap} clip="moving"><div id="setting-backup-list" className={s.block}>
        <div className={s.rowLabel}><Highlight text={SETTINGS_INDEX["backup-list"].label} /></div>
        {items.length === 0
          ? <div className={s.rowHint}>No backups yet</div>
          : <ul className={b.list}>
            {items.map((it) => (
              <li key={it.path} className={b.item}>
                <span className={b.date}>{when(it.created_ms)}</span>
                <span className={b.meta}>{reasonLabel(it.reason)} · {formatBackupSize(it.size)}</span>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(it)}>Restore</Button>
              </li>
            ))}
          </ul>}
      </div></Collapse>
      <Modal open={!!confirm} onClose={() => { if (!restoring) setConfirm(null); }} title="Restore backup"
        footer={<>
          <Button disabled={restoring} onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => confirm && void restore(confirm)}>{restoring ? "Restoring…" : "Restore and restart"}</Button>
        </>}>
        <p>Replace your current data with the backup from {confirm ? when(confirm.created_ms) : ""}? Your current data is backed up first.</p>
      </Modal>
    </div>
  );
}
