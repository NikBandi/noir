/**
 * Calendar sync engine: Google Calendar + Outlook two-way sync.
 *
 * Pull  every 5 min, on window focus and on "Sync now": per visible calendar, an incremental pull
 *       (Google syncToken / Graph deltaLink) upserted with origin "sync". A first pull (or an
 *       expired / month-old token) fetches 60 days back to 365 days ahead and removes local mirrors
 *       the provider no longer has.
 * Push  local edits to google/outlook events (origin "local") are queued (settings
 *       `calendar.syncQueue`) and sent in the background: create / patch only the changed fields /
 *       delete, guarded by the etag. Offline or throttled pushes retry with backoff.
 * Conflicts: the provider wins when its copy changed since the last sync (etag mismatch, 412, or an
 *       incoming change for an event with a queued edit); Noir keeps that version and shows a notice.
 *
 * All runs are serialized (one pull/push at a time). The engine starts once, from CalendarPage.tsx.
 */
import { toast } from "../../../app/contextMenu";
import { getSetting, setSetting } from "../../../lib/settings";
import {
  batchSyncChanges, deleteEvent, getEvent, listCalendarEvents, notifyEventsChanged, onEventsChanged, purgeCalendarEvents,
  updateEvent, upsertRemoteEvent, type CalEvent, type EventsChange,
} from "../events";
import { SyncError, oauthAdopt, oauthCancel, oauthConnect, oauthDisconnect } from "./api";
import { google } from "./google";
import { outlook } from "./outlook";
import { backoffMs, decodeToken, encodeToken, type EventFields, type RemoteChange, type RemoteProvider } from "./mapping";
import type { ProviderAdapter, SyncWindow } from "./provider";
import { dequeue, enqueue, onQueueSize, pendingIds, queued, retryLater, type QueueItem } from "./queue";
import {
  deleteAccountRows, getCalendar, insertAccount, listAccounts, listCalendars, saveCalendarSync, setCalendarVisible,
  syncCalendarList, updateAccountProfile, type AccountRow, type CalendarRow,
} from "./store";

export const ADAPTERS: Record<RemoteProvider, ProviderAdapter> = { google, outlook };

const DAY = 86_400_000;
const WINDOW_BACK = 60 * DAY;
const WINDOW_AHEAD = 365 * DAY;
/** Re-open the window (full pull) once a token is this old, so the range keeps moving with time. */
const TOKEN_MAX_AGE = 30 * DAY;
const POLL_MS = 5 * 60_000;
const FOCUS_GAP_MS = 60_000;
const CAL_LIST_EVERY = 6 * 3_600_000;
const FLUSH_DELAY_MS = 1_200;

export const DEFAULT_CALENDAR_KEY = "calendar.defaultCalendar";
export const NOIR_CALENDAR = "noir";
export const clientIdKey = (p: RemoteProvider) => `calendar.${p}.clientId`;

// ---- status ----------------------------------------------------------------------------------------------

export interface AccountSyncState { syncing: boolean; error: string | null; reauth: boolean }
export interface SyncStatus {
  syncing: boolean;
  /** Newest successful pull of any calendar. */
  lastSyncAt: number | null;
  /** Local edits waiting to be pushed. */
  pending: number;
  connecting: RemoteProvider | null;
  accounts: Record<string, AccountSyncState>;
}

let status: SyncStatus = { syncing: false, lastSyncAt: null, pending: 0, connecting: null, accounts: {} };
const statusListeners = new Set<() => void>();
const setStatus = (patch: Partial<SyncStatus>) => {
  status = { ...status, ...patch };
  statusListeners.forEach((fn) => fn());
};
const setAccountState = (id: string, patch: Partial<AccountSyncState>) => {
  const cur = status.accounts[id] ?? { syncing: false, error: null, reauth: false };
  setStatus({ accounts: { ...status.accounts, [id]: { ...cur, ...patch } } });
};
export const getSyncStatus = () => status;
export function onSyncStatus(fn: () => void): () => void {
  statusListeners.add(fn);
  return () => { statusListeners.delete(fn); };
}

async function refreshLastSync() {
  try {
    const cals = await listCalendars();
    const last = cals.reduce<number | null>((m, c) => (c.last_synced_at && (!m || c.last_synced_at > m) ? c.last_synced_at : m), null);
    setStatus({ lastSyncAt: last });
  } catch { /* db not ready */ }
}

// ---- serialization ---------------------------------------------------------------------------------------

let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

const asSyncError = (e: unknown) =>
  e instanceof SyncError ? e : new SyncError("io", e instanceof Error ? e.message : String(e));

const fieldsOf = (ev: CalEvent): EventFields => ({
  title: ev.title, description: ev.description, location: ev.location, start_at: ev.start_at, end_at: ev.end_at, all_day: ev.all_day,
});

const sameFields = (ev: CalEvent, f: EventFields) =>
  ev.title === f.title && ev.description === f.description && ev.location === f.location
  && ev.start_at === f.start_at && ev.end_at === f.end_at && ev.all_day === f.all_day;

const quote = (t: string) => `“${t || "(No title)"}”`;

// ---- pull ------------------------------------------------------------------------------------------------

async function pullCalendar(cal: CalendarRow): Promise<void> {
  const adapter = ADAPTERS[cal.provider];
  const now = Date.now();
  let tok = decodeToken(cal.sync_token);
  if (tok && (!tok.t || (tok.at && now - tok.at > TOKEN_MAX_AGE) || !tok.at)) tok = null;
  const window: SyncWindow = { from: now - WINDOW_BACK, to: now + WINDOW_AHEAD };
  const res = await adapter.pullChanges(cal.account_id, cal.remote_id, tok, window);
  await batchSyncChanges(() => applyPull(cal, adapter, res.changes, res.full ? res.window : null));
  const at = res.full || !tok ? now : tok.at;
  await saveCalendarSync(cal.id, res.token ? encodeToken({ t: res.token, from: res.window.from, to: res.window.to, at }) : null, Date.now());
}

async function applyPull(cal: CalendarRow, adapter: ProviderAdapter, changes: RemoteChange[], fullWindow: SyncWindow | null) {
  const local = await listCalendarEvents(cal.id);
  const byRemote = new Map(local.filter((e) => e.remote_id).map((e) => [e.remote_id as string, e]));
  const pending = await pendingIds();
  const seen = new Set<string>();
  const conflicts: string[] = [];

  for (const c of changes) {
    seen.add(c.remoteId);
    const ex = byRemote.get(c.remoteId);
    const isPending = !!ex && pending.has(ex.id);
    if (c.deleted) {
      if (!ex || ex.deleted_at) continue;
      if (isPending) { conflicts.push(ex.title); await dequeue(ex.id); }
      await deleteEvent(ex.id, "sync");
      continue;
    }
    if (ex) {
      const unchangedRemotely = !!c.etag && ex.etag === c.etag;
      if (unchangedRemotely && isPending) continue; // our queued edit is newer
      if (unchangedRemotely && !ex.deleted_at && sameFields(ex, c.fields)) continue;
      if (!unchangedRemotely && isPending) { conflicts.push(c.fields.title || ex.title); await dequeue(ex.id); }
    }
    await upsertRemoteEvent(cal.provider, c.remoteId, { ...c.fields, calendar_id: cal.id, etag: c.etag });
  }

  if (fullWindow) {
    // A full pull lists everything in the window: mirrors it didn't mention are gone remotely.
    for (const ex of local) {
      if (!ex.remote_id || ex.deleted_at || seen.has(ex.remote_id) || pending.has(ex.id)) continue;
      if (ex.start_at < fullWindow.to && ex.end_at > fullWindow.from) await deleteEvent(ex.id, "sync");
    }
  }

  if (conflicts.length) {
    toast(conflicts.length === 1
      ? `${quote(conflicts[0])} changed in ${adapter.label}, so Noir kept that version.`
      : `${conflicts.length} events changed in ${adapter.label}, so Noir kept those versions.`);
  }
}

// ---- push ------------------------------------------------------------------------------------------------

/** Remote wins: overwrite the local copy with the provider's current version (or remove it). */
async function takeRemote(ev: CalEvent, cal: CalendarRow, adapter: ProviderAdapter): Promise<"kept" | "deleted"> {
  const remote = ev.remote_id ? await adapter.getEvent(cal.account_id, cal.remote_id, ev.remote_id) : null;
  if (!remote || remote.deleted) {
    if (!ev.deleted_at) await deleteEvent(ev.id, "sync");
    return "deleted";
  }
  await upsertRemoteEvent(cal.provider, remote.remoteId, { ...remote.fields, calendar_id: cal.id, etag: remote.etag });
  return "kept";
}

async function pushOne(ev: CalEvent, cal: CalendarRow, item: QueueItem): Promise<void> {
  const adapter = ADAPTERS[cal.provider];
  const acc = cal.account_id;

  if (!cal.can_write) {
    if (ev.remote_id) await takeRemote(ev, cal, adapter);
    else await deleteEvent(ev.id, "sync");
    toast(`${quote(ev.title)} is in a read-only calendar, so the change wasn't saved.`);
    return;
  }

  if (ev.deleted_at) {
    if (!ev.remote_id) return;
    try {
      await adapter.deleteEvent(acc, cal.remote_id, ev.remote_id, ev.etag);
    } catch (e) {
      if (asSyncError(e).code !== "conflict") throw e;
      if ((await takeRemote(ev, cal, adapter)) === "kept") {
        toast(`${quote(ev.title)} changed in ${adapter.label}, so it wasn't deleted.`);
      }
    }
    return;
  }

  if (!ev.remote_id) {
    const r = await adapter.createEvent(acc, cal.remote_id, fieldsOf(ev));
    await updateEvent(ev.id, { remote_id: r.remoteId, etag: r.etag }, "sync");
    return;
  }

  try {
    const r = await adapter.updateEvent(acc, cal.remote_id, ev.remote_id, fieldsOf(ev), ev.etag);
    if (r.etag !== ev.etag) await updateEvent(ev.id, { etag: r.etag }, "sync");
  } catch (e) {
    const err = asSyncError(e);
    if (err.code === "conflict") {
      const outcome = await takeRemote(ev, cal, adapter);
      toast(outcome === "kept"
        ? `${quote(ev.title)} changed in ${adapter.label}, so Noir kept that version.`
        : `${quote(ev.title)} was deleted in ${adapter.label}.`);
    } else if (err.code === "gone") {
      if (item.restore) {
        // Undo of a delete that already reached the provider: create it again.
        const r = await adapter.createEvent(acc, cal.remote_id, fieldsOf(ev));
        await updateEvent(ev.id, { remote_id: r.remoteId, etag: r.etag }, "sync");
      } else {
        await deleteEvent(ev.id, "sync");
        toast(`${quote(ev.title)} was deleted in ${adapter.label}.`);
      }
    } else if (err.code === "forbidden") {
      await takeRemote(ev, cal, adapter).catch(() => {});
      toast(`${adapter.label} didn't allow changing ${quote(ev.title)}.`);
    } else throw err;
  }
}

let flushTimer: number | undefined;
function scheduleFlush(ms: number) {
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => { void exclusive(() => flushQueue()); }, Math.max(0, ms));
}

/** Push due queue entries (optionally for one account). Must run inside `exclusive`. */
async function flushQueue(onlyAccount?: string): Promise<void> {
  const now = Date.now();
  const blocked = new Set<string>();
  let offline = false;
  for (const item of await queued()) {
    if (item.nextAt > now) continue;
    const ev = await getEvent(item.eventId);
    if (!ev || ev.source === "noir" || !ev.calendar_id) { await dequeue(item.eventId, item.version); continue; }
    const cal = await getCalendar(ev.calendar_id);
    if (!cal) { await dequeue(item.eventId, item.version); continue; }
    if ((onlyAccount && cal.account_id !== onlyAccount) || blocked.has(cal.account_id)) continue;
    if (offline) continue;
    try {
      await pushOne(ev, cal, item);
      await dequeue(item.eventId, item.version);
    } catch (e) {
      const err = asSyncError(e);
      if (err.needsReauth) {
        blocked.add(cal.account_id);
        setAccountState(cal.account_id, { reauth: true, error: err.message });
      } else if (err.transient) {
        await retryLater(item.eventId, item.version, Date.now() + backoffMs(item.attempts), err.message);
        if (err.code === "network") offline = true;
      } else {
        await dequeue(item.eventId, item.version);
        toast(`Couldn't sync ${quote(ev.title)}: ${err.message}`);
      }
    }
  }
  // Wake up for the earliest retry.
  const next = (await queued()).reduce((m, i) => Math.min(m, i.nextAt), Infinity);
  if (Number.isFinite(next) && next > Date.now()) scheduleFlush(next - Date.now() + 250);
}

async function onLocalChange(c: EventsChange) {
  if (c.origin !== "local") return;
  let any = false;
  for (const id of c.ids) {
    const ev = await getEvent(id).catch(() => null);
    if (!ev || ev.source === "noir" || !ev.calendar_id) continue;
    await enqueue(id, c.kind === "restore");
    any = true;
  }
  if (any) scheduleFlush(FLUSH_DELAY_MS);
}

// ---- accounts --------------------------------------------------------------------------------------------

const calListAt = new Map<string, number>();

async function syncAccountInner(acc: AccountRow, refreshCalendars: boolean): Promise<void> {
  const adapter = ADAPTERS[acc.provider];
  if (!adapter) return;
  setAccountState(acc.id, { syncing: true });
  try {
    await flushQueue(acc.id);
    if (refreshCalendars || Date.now() - (calListAt.get(acc.id) ?? 0) > CAL_LIST_EVERY) {
      const removed = await syncCalendarList(acc.id, acc.provider, await adapter.listCalendars(acc.id));
      await purgeCalendarEvents(removed);
      calListAt.set(acc.id, Date.now());
    }
    const errors: string[] = [];
    for (const cal of await listCalendars(acc.id)) {
      if (!cal.visible) continue;
      try {
        await pullCalendar(cal);
      } catch (e) {
        const err = asSyncError(e);
        if (err.needsReauth || err.code === "network") throw err;
        errors.push(`${cal.name}: ${err.message}`);
      }
    }
    setAccountState(acc.id, { syncing: false, reauth: false, error: errors.length ? errors.join("\n") : null });
  } catch (e) {
    const err = asSyncError(e);
    const offline = err.code === "network";
    setAccountState(acc.id, {
      syncing: false,
      // Being offline says nothing about the sign-in, so keep whatever we knew.
      reauth: err.needsReauth || (offline && (status.accounts[acc.id]?.reauth ?? false)),
      error: offline ? "Offline. Noir will retry." : err.message,
    });
  }
}

let running: Promise<void> | null = null;
let lastRunAt = 0;

/** Push queued edits and pull every connected account. Concurrent calls share one run. */
export function syncNow(): Promise<void> {
  if (running) return running;
  lastRunAt = Date.now();
  setStatus({ syncing: true });
  running = exclusive(async () => {
    try {
      for (const acc of await listAccounts()) await syncAccountInner(acc, false);
    } catch { /* db not ready */ }
  }).finally(() => {
    running = null;
    setStatus({ syncing: false });
    void refreshLastSync();
  });
  return running;
}

/** Sync one account now (e.g. right after connecting). */
export function syncAccount(accountId: string, refreshCalendars = false): Promise<void> {
  return exclusive(async () => {
    const acc = (await listAccounts()).find((a) => a.id === accountId);
    if (acc) await syncAccountInner(acc, refreshCalendars);
  }).finally(() => void refreshLastSync());
}

/**
 * Browser sign-in, then store the account, fetch its calendars and do the first pull. Reconnecting an
 * account that is already in Noir (same provider + email) keeps its id, calendars and events.
 */
export async function connectAccount(provider: RemoteProvider, clientId: string, clientSecret?: string): Promise<string> {
  setStatus({ connecting: provider });
  try {
    await setSetting(clientIdKey(provider), clientId.trim());
    const r = await oauthConnect(provider, clientId.trim(), clientSecret?.trim() || undefined);
    const existing = (await listAccounts()).find((a) => a.provider === provider && a.email.toLowerCase() === r.email.toLowerCase());
    let id = r.accountId;
    if (existing) {
      await oauthAdopt(r.accountId, existing.id);
      await updateAccountProfile(existing.id, r.email, r.displayName);
      id = existing.id;
    } else {
      await insertAccount({ id, provider, email: r.email, display_name: r.displayName });
    }
    setAccountState(id, { reauth: false, error: null });
    setStatus({ connecting: null });
    await syncAccount(id, true);
    return id;
  } finally {
    setStatus({ connecting: null });
  }
}

export const cancelConnect = () => oauthCancel().catch(() => {});

/** Sign out and remove the account's calendars and their events from Noir (the provider keeps them). */
export function disconnectAccount(accountId: string): Promise<void> {
  return exclusive(async () => {
    await oauthDisconnect(accountId).catch(() => {});
    const calIds = await deleteAccountRows(accountId);
    await purgeCalendarEvents(calIds);
    calListAt.delete(accountId);
    const def = await getSetting<string>(DEFAULT_CALENDAR_KEY, NOIR_CALENDAR).catch(() => NOIR_CALENDAR);
    if (calIds.includes(def)) await setSetting(DEFAULT_CALENDAR_KEY, NOIR_CALENDAR);
    const { [accountId]: _gone, ...rest } = status.accounts;
    setStatus({ accounts: rest });
  }).finally(() => void refreshLastSync());
}

/** Show or hide a calendar's events everywhere. Showing one pulls it right away. */
export async function setCalendarShown(cal: CalendarRow, visible: boolean): Promise<void> {
  await setCalendarVisible(cal.id, visible);
  notifyEventsChanged();
  if (visible) {
    void exclusive(async () => {
      const fresh = await getCalendar(cal.id);
      if (fresh) await pullCalendar(fresh).catch(() => {});
    }).finally(() => void refreshLastSync());
  }
}

// ---- lifecycle ---------------------------------------------------------------------------------------------

let started = false;

/** Start background sync once per app run (no-op outside Tauri). */
export function startCalendarSync(): void {
  if (started || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  started = true;
  onEventsChanged((c) => { void onLocalChange(c); });
  onQueueSize((n) => setStatus({ pending: n }));
  window.setInterval(() => { void syncNow(); }, POLL_MS);
  window.addEventListener("focus", () => { if (Date.now() - lastRunAt > FOCUS_GAP_MS) void syncNow(); });
  window.addEventListener("online", () => scheduleFlush(0));
  void refreshLastSync();
  window.setTimeout(() => { void syncNow(); }, 2_500);
}
