/** Local backups: typed wrappers for the Rust commands in src-tauri/src/backup.rs, plus their settings. */
import { invoke } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "./settings";
import { todayKey } from "./dates";
import { shouldRunDaily, type BackupReason } from "./backupFormat";

export type { BackupReason } from "./backupFormat";
export interface BackupInfo { path: string; created_ms: number; size: number; reason: BackupReason }

export const BACKUP_ENABLED_KEY = "backup.enabled";
export const BACKUP_DIR_KEY = "backup.dir";
export const BACKUP_LAST_DAILY_KEY = "backup.lastDaily";

export const getBackupEnabled = () => getSetting<boolean>(BACKUP_ENABLED_KEY, true);
export const setBackupEnabled = (v: boolean) => setSetting(BACKUP_ENABLED_KEY, v);
/** null means the default folder (Documents\Noir Backups). */
export const getBackupDir = () => getSetting<string | null>(BACKUP_DIR_KEY, null);
export const setBackupDir = (v: string | null) => setSetting(BACKUP_DIR_KEY, v);

export const backupNow = (dir: string | null, reason: BackupReason) => invoke<BackupInfo>("backup_now", { dir, reason });
export const listBackups = (dir: string | null) => invoke<BackupInfo[]>("backup_list", { dir });
export const backupDefaultDir = () => invoke<string>("backup_default_dir");
/** Backs up the current data, then stages `path` to replace it on the next start. Relaunch afterwards. */
export const restoreBackup = (dir: string | null, path: string) => invoke<void>("backup_restore", { dir, path });
/** The outcome of the last restore, reported once after the restart (then cleared). */
// Rust hands the result over once; cache it so the startup toast and Settings > Backups both see it.
let restoreResult: Promise<string | null> | null = null;
export const takeRestoreResult = () => (restoreResult ??= invoke<string | null>("backup_restore_result").catch(() => null));
/** Drops a staged restore, for when the restore or the relaunch after it failed. */
export const cancelRestore = () => invoke<void>("backup_cancel_restore");
export const openBackupDir = (dir: string | null) => invoke<void>("backup_open_dir", { dir });

let dailyRunning = false;

/** Makes today's backup if backups are on and none ran today. Never throws. */
export async function runDailyBackup(): Promise<void> {
  if (dailyRunning) return;
  dailyRunning = true;
  try {
    const today = todayKey();
    const [enabled, last] = await Promise.all([getBackupEnabled(), getSetting<string | null>(BACKUP_LAST_DAILY_KEY, null)]);
    if (!shouldRunDaily(enabled, last, today)) return;
    await backupNow(await getBackupDir(), "daily");
    await setSetting(BACKUP_LAST_DAILY_KEY, today);
  } catch (e) {
    console.error("Daily backup failed", e);
  } finally {
    dailyRunning = false;
  }
}

const PRE_UPDATE_TIMEOUT_MS = 30_000;

/** Backs up before an update is installed, whether or not daily backups are on. Gives up after
 * 30 s so a slow cloud folder can't stall the update. Never throws. */
export async function backupBeforeUpdate(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), PRE_UPDATE_TIMEOUT_MS); });
    await Promise.race([backupNow(await getBackupDir(), "pre-update"), timeout]);
  } catch (e) {
    console.error("Pre-update backup failed", e);
  } finally {
    clearTimeout(timer);
  }
}
