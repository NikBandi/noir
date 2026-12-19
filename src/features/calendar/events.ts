/**
 * Calendar events data layer (table `events`, see src-tauri/src/db.rs).
 *
 * Conventions
 * - `start_at` / `end_at` are epoch ms; `end_at` is exclusive.
 * - All-day events start at local midnight of their first day and end at local midnight of the day
 *   after their last day (so a one-day all-day event spans exactly that day).
 * - Deletes are soft (`deleted_at`), so a sync layer can push the deletion and undo can restore it.
 *
 * Sync hooks (Google / Outlook later)
 * - `source`, `calendar_id`, `remote_id`, `etag` round-trip untouched through every read and write.
 * - Every mutation emits an `EventsChange` naming the ids and an `origin`. Local UI edits are
 *   `origin: "local"`; a sync engine writes with `origin: "sync"` so it can ignore its own echoes and
 *   queue only local changes for upload.
 * - `listEventsChangedSince` (including soft-deleted rows) and `findEventByRemoteId` /
 *   `upsertRemoteEvent` are the entry points a sync engine needs (see ./sync/engine.ts).
 * - Events in a calendar the user hid (`calendars.visible = 0`) are left out of `listEvents`.
 */
import { addDays, parseISO } from "date-fns";
import { bool, db, newId, now } from "../../lib/db";

export type EventSource = "noir" | "google" | "outlook";

export interface CalEvent {
  id: string;
  title: string;
  description: string;
  location: string;
  start_at: number;
  end_at: number;
  all_day: boolean;
  source: EventSource;
  calendar_id: string | null;
  remote_id: string | null;
  etag: string | null;
  todo_id: string | null;
  subject_id: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface EventInput {
  title: string;
  start_at: number;
  end_at: number;
  all_day?: boolean;
  description?: string;
  location?: string;
  subject_id?: string | null;
  todo_id?: string | null;
  source?: EventSource;
  calendar_id?: string | null;
  remote_id?: string | null;
  etag?: string | null;
}

export type EventPatch = Partial<Pick<CalEvent,
  "title" | "description" | "location" | "start_at" | "end_at" | "all_day" | "subject_id" | "todo_id"
  | "source" | "calendar_id" | "remote_id" | "etag">>;

export type ChangeOrigin = "local" | "sync";
export interface EventsChange {
  kind: "create" | "update" | "delete" | "restore";
  ids: string[];
  origin: ChangeOrigin;
  /** Local edits of synced events: the rows as they were just before the change (the sync base). */
  before?: CalEvent[];
}

interface EventRow extends Omit<CalEvent, "all_day"> { all_day: number }

const COLS = "id, title, description, location, start_at, end_at, all_day, source, calendar_id, remote_id, etag, todo_id, subject_id, created_at, updated_at, deleted_at";
const toEvent = (r: EventRow): CalEvent => ({
  ...r,
  all_day: bool(r.all_day),
  description: r.description ?? "",
  location: r.location ?? "",
  start_at: Number(r.start_at),
  end_at: Number(r.end_at),
  source: (r.source ?? "noir") as EventSource,
});

// ---- change notifications -------------------------------------------------------------------------

const listeners = new Set<(c: EventsChange) => void>();
/** Subscribe to every event mutation. Returns the unsubscribe function. */
export function onEventsChanged(fn: (c: EventsChange) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
let syncBatch: Set<string> | null = null;
function emit(c: EventsChange) {
  if (c.origin === "sync" && syncBatch) { c.ids.forEach((id) => syncBatch!.add(id)); return; }
  listeners.forEach((fn) => fn(c));
}

/**
 * Sync: run `fn` with origin-"sync" notifications collapsed into one `update` at the end, so a pull
 * of hundreds of events re-renders once. Local edits made meanwhile still notify immediately.
 */
export async function batchSyncChanges<T>(fn: () => Promise<T>): Promise<T> {
  if (syncBatch) return fn();
  const ids = new Set<string>();
  syncBatch = ids;
  try {
    return await fn();
  } finally {
    syncBatch = null;
    if (ids.size) emit({ kind: "update", ids: [...ids], origin: "sync" });
  }
}

/** Ask every view to reload (e.g. a calendar was shown or hidden). */
export function notifyEventsChanged(): void { emit({ kind: "update", ids: [], origin: "sync" }); }

// ---- queries ---------------------------------------------------------------------------------------

/** Live events overlapping [fromMs, toMs), ordered by start. Zero-length events count if they start in range. */
export async function listEvents(fromMs: number, toMs: number): Promise<CalEvent[]> {
  const rows = await (await db()).select<EventRow[]>(
    `SELECT ${COLS} FROM events
     WHERE deleted_at IS NULL AND start_at < $2 AND (end_at > $1 OR start_at >= $1)
       AND (calendar_id IS NULL OR calendar_id NOT IN (SELECT id FROM calendars WHERE visible = 0))
     ORDER BY all_day DESC, start_at, end_at DESC`,
    [fromMs, toMs]);
  return rows.map(toEvent);
}

/** Events on a local day ('YYYY-MM-DD'), all-day first. For the Today screen. */
export async function listEventsForDay(dateKey: string): Promise<CalEvent[]> {
  const start = parseISO(dateKey);
  return listEvents(start.getTime(), addDays(start, 1).getTime());
}

export async function getEvent(id: string): Promise<CalEvent | null> {
  const rows = await (await db()).select<EventRow[]>(`SELECT ${COLS} FROM events WHERE id = $1`, [id]);
  return rows[0] ? toEvent(rows[0]) : null;
}

/** Live events linked to a todo (time blocks). */
export async function listEventsForTodo(todoId: string): Promise<CalEvent[]> {
  const rows = await (await db()).select<EventRow[]>(
    `SELECT ${COLS} FROM events WHERE deleted_at IS NULL AND todo_id = $1 ORDER BY start_at`, [todoId]);
  return rows.map(toEvent);
}

/** Sync: every row (soft-deleted included) touched after `sinceMs`, optionally for one source. */
export async function listEventsChangedSince(sinceMs: number, source?: EventSource): Promise<CalEvent[]> {
  const rows = await (await db()).select<EventRow[]>(
    `SELECT ${COLS} FROM events WHERE updated_at > $1 ${source ? "AND source = $2" : ""} ORDER BY updated_at`,
    source ? [sinceMs, source] : [sinceMs]);
  return rows.map(toEvent);
}

/**
 * Sync: the local row mirroring a provider event, deleted or not. Pass `calendarId` to scope the
 * match: Google reuses one event id across calendars that share the event.
 */
export async function findEventByRemoteId(source: EventSource, remoteId: string, calendarId?: string | null): Promise<CalEvent | null> {
  const rows = await (await db()).select<EventRow[]>(
    calendarId
      ? `SELECT ${COLS} FROM events WHERE source = $1 AND remote_id = $2 AND calendar_id = $3 LIMIT 1`
      : `SELECT ${COLS} FROM events WHERE source = $1 AND remote_id = $2 LIMIT 1`,
    calendarId ? [source, remoteId, calendarId] : [source, remoteId]);
  return rows[0] ? toEvent(rows[0]) : null;
}

/** Sync: every row (deleted included) of one remote calendar, for diffing a pull. */
export async function listCalendarEvents(calendarId: string): Promise<CalEvent[]> {
  const rows = await (await db()).select<EventRow[]>(`SELECT ${COLS} FROM events WHERE calendar_id = $1`, [calendarId]);
  return rows.map(toEvent);
}

// ---- mutations -------------------------------------------------------------------------------------

export async function createEvent(input: EventInput, origin: ChangeOrigin = "local"): Promise<CalEvent> {
  const t = now();
  const ev: CalEvent = {
    id: newId(),
    title: input.title.trim(),
    description: input.description ?? "",
    location: input.location ?? "",
    start_at: input.start_at,
    end_at: Math.max(input.end_at, input.start_at),
    all_day: !!input.all_day,
    source: input.source ?? "noir",
    calendar_id: input.calendar_id ?? null,
    remote_id: input.remote_id ?? null,
    etag: input.etag ?? null,
    todo_id: input.todo_id ?? null,
    subject_id: input.subject_id ?? null,
    created_at: t,
    updated_at: t,
    deleted_at: null,
  };
  await (await db()).execute(
    `INSERT INTO events (id, title, description, location, start_at, end_at, all_day, source, calendar_id, remote_id, etag, todo_id, subject_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
    [ev.id, ev.title, ev.description, ev.location, ev.start_at, ev.end_at, ev.all_day ? 1 : 0, ev.source,
      ev.calendar_id, ev.remote_id, ev.etag, ev.todo_id, ev.subject_id, t]);
  emit({ kind: "create", ids: [ev.id], origin });
  return ev;
}

/** The row before a local edit, when it mirrors a provider event (the sync engine needs its base). */
async function syncedBefore(id: string, origin: ChangeOrigin): Promise<CalEvent[] | undefined> {
  if (origin !== "local") return undefined;
  const ev = await getEvent(id).catch(() => null);
  return ev?.remote_id ? [ev] : undefined;
}

export async function updateEvent(id: string, patch: EventPatch, origin: ChangeOrigin = "local"): Promise<void> {
  const keys = (Object.keys(patch) as (keyof EventPatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  const before = await syncedBefore(id, origin);
  const vals: unknown[] = keys.map((k) => {
    const v = patch[k];
    if (k === "all_day") return v ? 1 : 0;
    if (k === "title") return String(v).trim();
    return v;
  });
  vals.push(now(), id);
  await (await db()).execute(
    `UPDATE events SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = $${vals.length - 1} WHERE id = $${vals.length}`,
    vals);
  emit({ kind: "update", ids: [id], origin, before });
}

/** Soft delete. Undo with `restoreEvent`. */
export async function deleteEvent(id: string, origin: ChangeOrigin = "local"): Promise<void> {
  const t = now();
  const before = await syncedBefore(id, origin);
  await (await db()).execute("UPDATE events SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, id]);
  emit({ kind: "delete", ids: [id], origin, before });
}

export async function restoreEvent(id: string, origin: ChangeOrigin = "local"): Promise<void> {
  const before = await syncedBefore(id, origin);
  await (await db()).execute("UPDATE events SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now(), id]);
  emit({ kind: "restore", ids: [id], origin, before });
}

/**
 * Sync: insert or update the local mirror of a provider event (matched on source + remote_id).
 * `deleted` soft-deletes it. Emits with origin "sync".
 */
export async function upsertRemoteEvent(
  source: Exclude<EventSource, "noir">,
  remoteId: string,
  fields: Omit<EventInput, "source" | "remote_id">,
  deleted = false,
): Promise<CalEvent | null> {
  const existing = await findEventByRemoteId(source, remoteId, fields.calendar_id);
  if (!existing) {
    if (deleted) return null;
    return createEvent({ ...fields, source, remote_id: remoteId }, "sync");
  }
  const { title, start_at, end_at, all_day, description, location, subject_id, todo_id, calendar_id, etag } = fields;
  await updateEvent(existing.id, { title, start_at, end_at, all_day, description, location, subject_id, todo_id, calendar_id, etag }, "sync");
  if (deleted && !existing.deleted_at) await deleteEvent(existing.id, "sync");
  if (!deleted && existing.deleted_at) await restoreEvent(existing.id, "sync");
  return getEvent(existing.id);
}

/** Sync: hard-delete the mirrors of remote calendars (account disconnected, calendar removed). */
export async function purgeCalendarEvents(calendarIds: string[]): Promise<void> {
  if (!calendarIds.length) return;
  const d = await db();
  const ph = calendarIds.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await d.select<{ id: string }[]>(`SELECT id FROM events WHERE calendar_id IN (${ph})`, calendarIds);
  await d.execute(`DELETE FROM events WHERE calendar_id IN (${ph})`, calendarIds);
  emit({ kind: "delete", ids: rows.map((r) => r.id), origin: "sync" });
}
