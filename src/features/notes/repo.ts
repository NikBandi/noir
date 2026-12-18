/** Notes data layer. `content` is the TipTap JSON document (stringified); `plain_text` feeds search and snippets. */
import { bool, db, newId, now } from "../../lib/db";

export interface Note {
  id: string;
  title: string;
  /** TipTap JSON document, stringified. Empty string for a brand-new note. */
  content: string;
  plain_text: string;
  subject_id: string | null;
  pinned: boolean;
  todo_id: string | null;
  event_id: string | null;
  created_at: number;
  updated_at: number;
}

/** A list row: everything but the (potentially large) document. */
export type NoteSummary = Omit<Note, "content">;

export type NoteFilter =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "unfiled" }
  | { kind: "subject"; id: string };

export type NotePatch = Partial<Pick<Note, "title" | "content" | "plain_text" | "subject_id" | "pinned" | "todo_id" | "event_id">>;

export interface NoteCounts { all: number; pinned: number; unfiled: number; bySubject: Record<string, number> }

interface NoteRow extends Omit<Note, "pinned"> { pinned: number }

const SUMMARY_COLS = "id, title, plain_text, subject_id, pinned, todo_id, event_id, created_at, updated_at";
const ALL_COLS = `${SUMMARY_COLS}, content`;
const LIVE_SUBJECTS = "SELECT id FROM subjects WHERE deleted_at IS NULL";

const toNote = <T extends { pinned: number }>(r: T) => ({ ...r, pinned: bool(r.pinned) });

// ---- serial queue: keeps a flush-on-switch write ordered before the next read --------------------------

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn);
  chain = p.catch(() => undefined);
  return p;
}

// ---- change notifications ----------------------------------------------------------------------------

const listeners = new Set<() => void>();
/** Subscribe to any note mutation. Returns the unsubscribe function. */
export function onNotesChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function emitNotesChanged() { listeners.forEach((fn) => fn()); }

// ---- queries -----------------------------------------------------------------------------------------

/** Escape LIKE wildcards; pair with `ESCAPE '\'`. */
const likeArg = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** Live notes in a notebook, optionally filtered by a search over title + plain_text. Pinned first, then most recent. */
export function listNotes(filter: NoteFilter = { kind: "all" }, search = ""): Promise<NoteSummary[]> {
  return serial(async () => {
    const where = ["deleted_at IS NULL"];
    const args: unknown[] = [];
    if (filter.kind === "pinned") where.push("pinned = 1");
    else if (filter.kind === "unfiled") where.push(`(subject_id IS NULL OR subject_id NOT IN (${LIVE_SUBJECTS}))`);
    else if (filter.kind === "subject") { args.push(filter.id); where.push(`subject_id = $${args.length}`); }
    const q = search.trim();
    if (q) {
      args.push(likeArg(q));
      where.push(`(title LIKE $${args.length} ESCAPE '\\' OR plain_text LIKE $${args.length} ESCAPE '\\')`);
    }
    const rows = await (await db()).select<(Omit<NoteSummary, "pinned"> & { pinned: number })[]>(
      `SELECT ${SUMMARY_COLS} FROM notes WHERE ${where.join(" AND ")} ORDER BY pinned DESC, updated_at DESC`, args);
    return rows.map(toNote);
  });
}

export function noteCounts(): Promise<NoteCounts> {
  return serial(async () => {
    const d = await db();
    const rows = await d.select<{ subject_id: string | null; pinned: number }[]>(
      "SELECT subject_id, pinned FROM notes WHERE deleted_at IS NULL");
    const live = new Set((await d.select<{ id: string }[]>(LIVE_SUBJECTS)).map((r) => r.id));
    const out: NoteCounts = { all: rows.length, pinned: 0, unfiled: 0, bySubject: {} };
    for (const r of rows) {
      if (bool(r.pinned)) out.pinned++;
      if (r.subject_id && live.has(r.subject_id)) out.bySubject[r.subject_id] = (out.bySubject[r.subject_id] ?? 0) + 1;
      else out.unfiled++;
    }
    return out;
  });
}

export function getNote(id: string): Promise<Note | null> {
  return serial(async () => {
    const rows = await (await db()).select<NoteRow[]>(`SELECT ${ALL_COLS} FROM notes WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return rows[0] ? toNote(rows[0]) : null;
  });
}

export function listNotesForTodo(todoId: string): Promise<NoteSummary[]> {
  return serial(async () => (await (await db()).select<NoteRow[]>(
    `SELECT ${SUMMARY_COLS} FROM notes WHERE todo_id = $1 AND deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC`, [todoId])).map(toNote));
}

export function listNotesForEvent(eventId: string): Promise<NoteSummary[]> {
  return serial(async () => (await (await db()).select<NoteRow[]>(
    `SELECT ${SUMMARY_COLS} FROM notes WHERE event_id = $1 AND deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC`, [eventId])).map(toNote));
}

// ---- mutations ---------------------------------------------------------------------------------------

export interface NoteInput { subjectId?: string | null; todoId?: string | null; eventId?: string | null; title?: string }

export async function createNote(input: NoteInput = {}): Promise<Note> {
  const t = now();
  const note: Note = {
    id: newId(), title: input.title ?? "", content: "", plain_text: "",
    subject_id: input.subjectId ?? null, pinned: false, todo_id: input.todoId ?? null, event_id: input.eventId ?? null,
    created_at: t, updated_at: t,
  };
  await serial(async () => (await db()).execute(
    `INSERT INTO notes (id, title, content, plain_text, subject_id, pinned, todo_id, event_id, created_at, updated_at)
     VALUES ($1, $2, '', '', $3, 0, $4, $5, $6, $6)`,
    [note.id, note.title, note.subject_id, note.todo_id, note.event_id, t]));
  emitNotesChanged();
  return note;
}

/**
 * Patch a note. Content edits bump `updated_at` (returned); pin toggles alone do not,
 * so pinning never reshuffles the "recent" order.
 */
export async function updateNote(id: string, patch: NotePatch): Promise<number | null> {
  const keys = (Object.keys(patch) as (keyof NotePatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return null;
  const vals: unknown[] = keys.map((k) => (k === "pinned" ? (patch.pinned ? 1 : 0) : patch[k]));
  const sets = keys.map((k, i) => `${k} = $${i + 1}`);
  const bump = keys.some((k) => k !== "pinned");
  const t = now();
  if (bump) { vals.push(t); sets.push(`updated_at = $${vals.length}`); }
  vals.push(id);
  await serial(async () => (await db()).execute(`UPDATE notes SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals));
  emitNotesChanged();
  return bump ? t : null;
}

export const setNotePinned = (id: string, pinned: boolean) => updateNote(id, { pinned });

/** Soft delete. Undo with `restoreNote`. */
export async function deleteNote(id: string): Promise<void> {
  await serial(async () => (await db()).execute("UPDATE notes SET deleted_at = $1 WHERE id = $2", [now(), id]));
  emitNotesChanged();
}

export async function restoreNote(id: string): Promise<void> {
  await serial(async () => (await db()).execute("UPDATE notes SET deleted_at = NULL WHERE id = $1", [id]));
  emitNotesChanged();
}
