/**
 * Alarms data API. Public surface used by other features (Todos uses it for todo reminders,
 * Today for "next alarm"). Every mutation re-syncs Rust via alarmsSync().
 */
import { open } from "@tauri-apps/plugin-dialog";
import { addDays, format, parse } from "date-fns";
import { bool, db, newId, now } from "../../lib/db";
import { toDateKey } from "../../lib/dates";
import { alarmDismiss, alarmsSync, BUILTIN_SOUNDS, soundImport, type AlarmDto } from "../../lib/native";

export interface Alarm {
  id: string;
  time: string;          // "HH:MM" 24h
  label: string;
  repeatDays: number[];  // 0=Sun..6=Sat; empty = one-off
  date: string | null;   // "YYYY-MM-DD" when one-off
  sound: string;         // "builtin:noir" or absolute file path
  snoozeMin: number;
  enabled: boolean;
  todoId: string | null;
}

export type AlarmInput = Partial<Omit<Alarm, "id">> & { id?: string; time: string };

export const DEFAULT_SOUND = "builtin:noir";
/** Fired on window whenever alarms change (saved, toggled, fired, deleted) so lists can refresh. */
export const ALARMS_CHANGED = "noir:alarms-changed";
export const SOUNDS_CHANGED = "noir:sounds-changed";

interface AlarmRow {
  id: string; time: string; label: string; repeat_days: string; date: string | null; sound: string;
  snooze_min: number; enabled: number; todo_id: string | null;
}

function parseDays(raw: string): number[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort() : [];
  } catch {
    return [];
  }
}

const fromRow = (r: AlarmRow): Alarm => ({
  id: r.id,
  time: r.time,
  label: r.label ?? "",
  repeatDays: parseDays(r.repeat_days),
  date: r.date,
  sound: r.sound || DEFAULT_SOUND,
  snoozeMin: Number(r.snooze_min) || 9,
  enabled: bool(r.enabled),
  todoId: r.todo_id,
});

const toDto = (a: Alarm): AlarmDto => ({
  id: a.id, time: a.time, label: a.label, repeatDays: a.repeatDays, date: a.date,
  sound: a.sound, snoozeMin: a.snoozeMin, enabled: a.enabled,
});

const SELECT = "SELECT id, time, label, repeat_days, date, sound, snooze_min, enabled, todo_id FROM alarms";

// ------------------------------------------------------------------ time helpers

const hm = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return { h: h || 0, m: m || 0 };
};

const at = (day: Date, time: string) => {
  const { h, m } = hm(time);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0);
};

/** Next date ("YYYY-MM-DD") on which `time` is still ahead of `from`. */
export function nextDateFor(time: string, from = new Date()): string {
  const today = at(from, time);
  return toDateKey(today.getTime() > from.getTime() ? today : addDays(today, 1));
}

/** Epoch ms of the next ring of an enabled alarm after `from`, or null. */
export function nextFireTime(a: Alarm, from = new Date()): number | null {
  if (!a.enabled) return null;
  if (a.repeatDays.length === 0) {
    if (!a.date) return null;
    const t = at(parse(a.date, "yyyy-MM-dd", from), a.time).getTime();
    return t > from.getTime() ? t : null;
  }
  for (let i = 0; i < 8; i++) {
    const day = addDays(from, i);
    if (!a.repeatDays.includes(day.getDay())) continue;
    const t = at(day, a.time).getTime();
    if (t > from.getTime()) return t;
  }
  return null;
}

/** "7:05" + "AM" from "07:05". */
export function displayTime(time: string): { clock: string; meridiem: string } {
  const { h, m } = hm(time);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { clock: `${h12}:${String(m).padStart(2, "0")}`, meridiem: h < 12 ? "AM" : "PM" };
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Daily", "Weekdays", "Weekends", "Mon Wed Fri", "Once · Fri 19". */
export function repeatSummary(a: Pick<Alarm, "repeatDays" | "date">): string {
  const d = a.repeatDays;
  if (d.length === 0) {
    if (!a.date) return "Once";
    return `Once · ${format(parse(a.date, "yyyy-MM-dd", new Date()), "EEE d")}`;
  }
  if (d.length === 7) return "Daily";
  if (d.length === 5 && [1, 2, 3, 4, 5].every((x) => d.includes(x))) return "Weekdays";
  if (d.length === 2 && d.includes(0) && d.includes(6)) return "Weekends";
  return d.map((x) => DAY_SHORT[x]).join(" ");
}

/** "Rings in 7h 12m". */
export function ringsIn(atMs: number, from = Date.now()): string {
  const mins = Math.max(0, Math.ceil((atMs - from) / 60000));
  if (mins < 1) return "Rings in less than a minute";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  const parts = d > 0 ? [`${d}d`, h ? `${h}h` : ""] : [h ? `${h}h` : "", m ? `${m}m` : ""];
  return `Rings in ${parts.filter(Boolean).join(" ")}`;
}

// ------------------------------------------------------------------ alarms

export async function listAlarms(): Promise<Alarm[]> {
  const d = await db();
  const rows = await d.select<AlarmRow[]>(`${SELECT} WHERE deleted_at IS NULL ORDER BY time ASC, created_at ASC`);
  return rows.map(fromRow);
}

async function getAlarm(id: string): Promise<Alarm | null> {
  const d = await db();
  const rows = await d.select<AlarmRow[]>(`${SELECT} WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return rows[0] ? fromRow(rows[0]) : null;
}

/** Sends every enabled, non-deleted alarm to the Rust scheduler and notifies listeners. */
export async function syncAlarms(): Promise<void> {
  try {
    const all = await listAlarms();
    await alarmsSync(all.filter((a) => a.enabled).map(toDto));
  } catch (e) {
    console.error("[alarms] sync failed", e);
  } finally {
    window.dispatchEvent(new Event(ALARMS_CHANGED));
  }
}

/** Insert or update. One-off alarms without a date get the next occurrence of `time`. */
export async function saveAlarm(input: AlarmInput): Promise<Alarm> {
  const d = await db();
  const existing = input.id ? await getAlarm(input.id) : null;
  const base: Alarm = existing ?? {
    id: input.id ?? newId(), time: input.time, label: "", repeatDays: [], date: null,
    sound: DEFAULT_SOUND, snoozeMin: 9, enabled: true, todoId: null,
  };
  const a: Alarm = { ...base, ...stripUndefined(input), id: base.id } as Alarm;
  a.repeatDays = [...new Set(a.repeatDays)].filter((x) => x >= 0 && x <= 6).sort();
  a.snoozeMin = Math.max(1, Math.round(a.snoozeMin || 9));
  if (a.repeatDays.length > 0) {
    a.date = null;
  } else if (!a.date || (a.enabled && nextFireTime({ ...a, enabled: true }) === null)) {
    // One-off with no date, or re-enabled after its moment passed: ring at the next occurrence.
    a.date = nextDateFor(a.time);
  }
  const t = now();
  if (existing) {
    await d.execute(
      `UPDATE alarms SET time=$1, label=$2, repeat_days=$3, date=$4, sound=$5, snooze_min=$6, enabled=$7, todo_id=$8, updated_at=$9 WHERE id=$10`,
      [a.time, a.label, JSON.stringify(a.repeatDays), a.date, a.sound, a.snoozeMin, a.enabled ? 1 : 0, a.todoId, t, a.id],
    );
  } else {
    await d.execute(
      `INSERT INTO alarms (id, time, label, repeat_days, date, sound, snooze_min, enabled, todo_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
      [a.id, a.time, a.label, JSON.stringify(a.repeatDays), a.date, a.sound, a.snoozeMin, a.enabled ? 1 : 0, a.todoId, t],
    );
  }
  await syncAlarms();
  return a;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Launch cleanup: one-off alarms whose moment passed while Noir wasn't running (so they never rang)
 * are switched off instead of showing as enabled forever. A small margin leaves alarms that are due
 * right now to the scheduler.
 */
export async function disableMissedOneOffs(from = new Date()): Promise<void> {
  const cutoff = from.getTime() - 2 * 60_000;
  const missed = (await listAlarms()).filter(
    (a) => a.enabled && a.repeatDays.length === 0 && !!a.date && at(parse(a.date, "yyyy-MM-dd", from), a.time).getTime() < cutoff,
  );
  if (missed.length === 0) return;
  const d = await db();
  const t = now();
  for (const a of missed) {
    await d.execute("UPDATE alarms SET enabled = 0, updated_at = $1 WHERE id = $2 AND enabled = 1", [t, a.id]);
  }
}

/** Turns an alarm off without touching anything else (used after a one-off alarm rings). */
export async function disableAlarm(id: string): Promise<void> {
  const d = await db();
  await d.execute("UPDATE alarms SET enabled = 0, updated_at = $1 WHERE id = $2 AND enabled = 1", [now(), id]);
  await syncAlarms();
}

export async function deleteAlarm(id: string): Promise<void> {
  const d = await db();
  const t = now();
  await d.execute("UPDATE alarms SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, id]);
  await syncAlarms();
  // Drop any pending snooze for it.
  await alarmDismiss(id).catch(() => {});
}

/** Undoes deleteAlarm (deleted rows keep their id and settings). */
export async function restoreAlarm(id: string): Promise<void> {
  const d = await db();
  await d.execute("UPDATE alarms SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now(), id]);
  await syncAlarms();
}

export async function alarmsForTodo(todoId: string): Promise<Alarm[]> {
  const d = await db();
  const rows = await d.select<AlarmRow[]>(`${SELECT} WHERE todo_id = $1 AND deleted_at IS NULL ORDER BY time ASC`, [todoId]);
  return rows.map(fromRow);
}

/** Next enabled alarm to ring from now, with its fire time (epoch ms). */
export async function nextAlarm(): Promise<{ alarm: Alarm; at: number } | null> {
  const from = new Date();
  let best: { alarm: Alarm; at: number } | null = null;
  for (const alarm of await listAlarms()) {
    const t = nextFireTime(alarm, from);
    if (t !== null && (!best || t < best.at)) best = { alarm, at: t };
  }
  return best;
}

/** Titles of the given todos (for "linked to" labels). */
export async function todoTitles(ids: string[]): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  const d = await db();
  const ph = ids.map((_, i) => `$${i + 1}`).join(",");
  const rows = await d.select<{ id: string; title: string }[]>(`SELECT id, title FROM todos WHERE id IN (${ph}) AND deleted_at IS NULL`, ids);
  return Object.fromEntries(rows.map((r) => [r.id, r.title]));
}

// ------------------------------------------------------------------ sounds

export interface SoundOption {
  id: string | null;   // null for built-ins
  source: string;      // "builtin:*" or file path
  name: string;
  builtin: boolean;
}

export const BUILTIN_OPTIONS: SoundOption[] = BUILTIN_SOUNDS.map((s) => ({ id: null, source: s.source, name: s.name, builtin: true }));

export async function listCustomSounds(): Promise<SoundOption[]> {
  const d = await db();
  const rows = await d.select<{ id: string; name: string; file_path: string }[]>(
    "SELECT id, name, file_path FROM sounds WHERE deleted_at IS NULL ORDER BY created_at ASC",
  );
  return rows.map((r) => ({ id: r.id, source: r.file_path, name: r.name, builtin: false }));
}

export async function listSounds(): Promise<SoundOption[]> {
  return [...BUILTIN_OPTIONS, ...(await listCustomSounds())];
}

export function soundName(source: string, sounds: SoundOption[]): string {
  const hit = sounds.find((s) => s.source === source);
  if (hit) return hit.name;
  if (source.startsWith("builtin:")) return "Noir";
  return source.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ?? "Custom";
}

/** Opens a file picker, copies the chosen file into the app data folder, and records it. Null if cancelled. */
export async function importSound(): Promise<SoundOption | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    title: "Add custom sound",
    filters: [{ name: "Audio", extensions: ["mp3", "wav", "ogg", "flac"] }],
  });
  if (!picked || Array.isArray(picked)) return null;
  const { name, filePath } = await soundImport(picked);
  const d = await db();
  const id = newId();
  const t = now();
  await d.execute(
    "INSERT INTO sounds (id, name, file_path, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)",
    [id, name, filePath, t],
  );
  window.dispatchEvent(new Event(SOUNDS_CHANGED));
  return { id, source: filePath, name, builtin: false };
}

/**
 * Soft-deletes a custom sound; alarms using it fall back to builtin:noir.
 * Returns the ids of the alarms that were switched, so restoreSound can undo it.
 */
export async function deleteSound(id: string): Promise<string[]> {
  const d = await db();
  const rows = await d.select<{ file_path: string }[]>("SELECT file_path FROM sounds WHERE id = $1", [id]);
  const t = now();
  await d.execute("UPDATE sounds SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, id]);
  let switched: string[] = [];
  if (rows[0]) {
    const users = await d.select<{ id: string }[]>(
      "SELECT id FROM alarms WHERE sound = $1 AND deleted_at IS NULL", [rows[0].file_path],
    );
    switched = users.map((r) => r.id);
    await d.execute(
      "UPDATE alarms SET sound = $1, updated_at = $2 WHERE sound = $3 AND deleted_at IS NULL",
      [DEFAULT_SOUND, t, rows[0].file_path],
    );
  }
  window.dispatchEvent(new Event(SOUNDS_CHANGED));
  await syncAlarms();
  return switched;
}

/** Undoes deleteSound: brings the sound back and re-points the alarms it had (the file is never removed). */
export async function restoreSound(id: string, alarmIds: string[]): Promise<void> {
  const d = await db();
  const rows = await d.select<{ file_path: string }[]>("SELECT file_path FROM sounds WHERE id = $1", [id]);
  const t = now();
  await d.execute("UPDATE sounds SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [t, id]);
  if (rows[0]) {
    for (const a of alarmIds) {
      await d.execute(
        "UPDATE alarms SET sound = $1, updated_at = $2 WHERE id = $3 AND sound = $4",
        [rows[0].file_path, t, a, DEFAULT_SOUND],
      );
    }
  }
  window.dispatchEvent(new Event(SOUNDS_CHANGED));
  await syncAlarms();
}

/** A one-off alarm whose time is in the past: it can't ring again until it's given a new date. */
export function isPassedOneOff(a: Alarm, nowMs = Date.now()): boolean {
  if (a.repeatDays.length || !a.date) return false;
  const [h, m] = a.time.split(":").map(Number);
  const d = new Date(`${a.date}T00:00:00`); d.setHours(h, m, 0, 0);
  return d.getTime() <= nowMs;
}
