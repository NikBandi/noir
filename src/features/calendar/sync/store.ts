/**
 * Tables `calendar_accounts` and `calendars` (src-tauri/src/db.rs, migration 3). These rows are local
 * mirrors of provider state, so they are hard-deleted when an account or calendar goes away.
 */
import { bool, db, newId, now } from "../../../lib/db";
import type { ColorName } from "../../../lib/palette";
import type { RemoteCalendar, RemoteProvider } from "./mapping";

export interface AccountRow {
  id: string;
  provider: RemoteProvider;
  email: string;
  display_name: string;
  created_at: number;
}

export interface CalendarRow {
  id: string;
  account_id: string;
  provider: RemoteProvider;
  remote_id: string;
  name: string;
  color: ColorName;
  visible: boolean;
  is_primary: boolean;
  can_write: boolean;
  sync_token: string | null;
  last_synced_at: number | null;
}

type CalRowRaw = Omit<CalendarRow, "visible" | "is_primary" | "can_write"> & { visible: number; is_primary: number; can_write: number };
const toCal = (r: CalRowRaw): CalendarRow => ({
  ...r,
  visible: bool(r.visible),
  is_primary: bool(r.is_primary),
  can_write: bool(r.can_write),
  last_synced_at: r.last_synced_at == null ? null : Number(r.last_synced_at),
});

const CAL_COLS = "id, account_id, provider, remote_id, name, color, visible, is_primary, can_write, sync_token, last_synced_at";

// ---- change notifications ----------------------------------------------------------------------------

const listeners = new Set<() => void>();
export function onCalendarsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const notifyCalendarsChanged = () => listeners.forEach((fn) => fn());

// ---- accounts -----------------------------------------------------------------------------------------

export async function listAccounts(): Promise<AccountRow[]> {
  return (await db()).select<AccountRow[]>(
    "SELECT id, provider, email, display_name, created_at FROM calendar_accounts WHERE deleted_at IS NULL ORDER BY created_at");
}

export async function getAccount(id: string): Promise<AccountRow | null> {
  const rows = await (await db()).select<AccountRow[]>(
    "SELECT id, provider, email, display_name, created_at FROM calendar_accounts WHERE id = $1 AND deleted_at IS NULL", [id]);
  return rows[0] ?? null;
}

export async function insertAccount(a: { id: string; provider: RemoteProvider; email: string; display_name: string }): Promise<void> {
  const t = now();
  await (await db()).execute(
    `INSERT INTO calendar_accounts (id, provider, email, display_name, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)`,
    [a.id, a.provider, a.email, a.display_name, t]);
  notifyCalendarsChanged();
}

export async function updateAccountProfile(id: string, email: string, displayName: string): Promise<void> {
  await (await db()).execute("UPDATE calendar_accounts SET email = $1, display_name = $2, updated_at = $3 WHERE id = $4",
    [email, displayName, now(), id]);
  notifyCalendarsChanged();
}

/** Remove the account and its calendars. Returns the removed calendar ids (their events are the caller's). */
export async function deleteAccountRows(id: string): Promise<string[]> {
  const d = await db();
  const cals = await d.select<{ id: string }[]>("SELECT id FROM calendars WHERE account_id = $1", [id]);
  await d.execute("DELETE FROM calendars WHERE account_id = $1", [id]);
  await d.execute("DELETE FROM calendar_accounts WHERE id = $1", [id]);
  notifyCalendarsChanged();
  return cals.map((c) => c.id);
}

// ---- calendars ----------------------------------------------------------------------------------------

export async function listCalendars(accountId?: string): Promise<CalendarRow[]> {
  const rows = await (await db()).select<CalRowRaw[]>(
    `SELECT ${CAL_COLS} FROM calendars WHERE deleted_at IS NULL ${accountId ? "AND account_id = $1" : ""}
     ORDER BY is_primary DESC, name COLLATE NOCASE`,
    accountId ? [accountId] : []);
  return rows.map(toCal);
}

export async function getCalendar(id: string): Promise<CalendarRow | null> {
  const rows = await (await db()).select<CalRowRaw[]>(`SELECT ${CAL_COLS} FROM calendars WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return rows[0] ? toCal(rows[0]) : null;
}

/**
 * Mirror the provider's calendar list. New calendars are inserted (visibility from the provider),
 * existing ones get their name / color / access refreshed (visibility is the user's), and calendars
 * that disappeared are removed. Returns the removed ids.
 */
export async function syncCalendarList(accountId: string, provider: RemoteProvider, remote: RemoteCalendar[]): Promise<string[]> {
  const d = await db();
  const existing = await listCalendars(accountId);
  const byRemote = new Map(existing.map((c) => [c.remote_id, c]));
  const t = now();
  for (const rc of remote) {
    const cur = byRemote.get(rc.remoteId);
    if (cur) {
      byRemote.delete(rc.remoteId);
      if (cur.name !== rc.name || cur.color !== rc.color || cur.is_primary !== rc.isPrimary || cur.can_write !== rc.canWrite) {
        await d.execute("UPDATE calendars SET name = $1, color = $2, is_primary = $3, can_write = $4, updated_at = $5 WHERE id = $6",
          [rc.name, rc.color, rc.isPrimary ? 1 : 0, rc.canWrite ? 1 : 0, t, cur.id]);
      }
    } else {
      await d.execute(
        `INSERT INTO calendars (id, account_id, provider, remote_id, name, color, visible, is_primary, can_write, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
        [newId(), accountId, provider, rc.remoteId, rc.name, rc.color, rc.visible ? 1 : 0, rc.isPrimary ? 1 : 0, rc.canWrite ? 1 : 0, t]);
    }
  }
  const removed = [...byRemote.values()].map((c) => c.id);
  for (const id of removed) await d.execute("DELETE FROM calendars WHERE id = $1", [id]);
  notifyCalendarsChanged();
  return removed;
}

export async function setCalendarVisible(id: string, visible: boolean): Promise<void> {
  await (await db()).execute("UPDATE calendars SET visible = $1, updated_at = $2 WHERE id = $3", [visible ? 1 : 0, now(), id]);
  notifyCalendarsChanged();
}

export async function saveCalendarSync(id: string, syncToken: string | null, syncedAt: number): Promise<void> {
  await (await db()).execute("UPDATE calendars SET sync_token = $1, last_synced_at = $2, updated_at = $2 WHERE id = $3",
    [syncToken, syncedAt, id]);
  notifyCalendarsChanged();
}
