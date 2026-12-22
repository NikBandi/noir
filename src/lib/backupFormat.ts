/** Pure helpers for backups (no imports, so node tests can load them). */
export type BackupReason = "daily" | "manual" | "pre-update" | "pre-restore";

/** The daily backup runs when backups are on and none has run today. */
export function shouldRunDaily(enabled: boolean, lastDaily: string | null, today: string): boolean {
  return enabled && lastDaily !== today;
}

export function formatBackupSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

const LABELS: Record<BackupReason, string> = {
  daily: "Daily", manual: "Manual", "pre-update": "Before update", "pre-restore": "Before restore",
};
export type RestoreResult = { ok: true; createdMs: number | null } | { ok: false; reason: string };

/** Parses the marker the app writes after a restore: "ok <created_ms>", "ok" or "failed: <reason>". */
export function parseRestoreResult(text: string | null): RestoreResult | null {
  if (!text) return null;
  const t = text.trim();
  if (t === "ok") return { ok: true, createdMs: null };
  const m = /^ok (\d+)$/.exec(t);
  if (m) return { ok: true, createdMs: Number(m[1]) };
  if (t.startsWith("failed:")) return { ok: false, reason: t.slice(7).trim() || "unknown error" };
  return null;
}

export const reasonLabel = (r: BackupReason) => LABELS[r] ?? r;
