/** Notes data layer. `content` is the TipTap JSON document (stringified); `plain_text` feeds search and snippets. */
import { bool, db, newId, now } from "../../lib/db";

export interface Note {
  id: string;
  title: string;
  /** TipTap JSON document, stringified. Empty string for a brand-new note. */
  content: string;
  plain_text: string;
  subject_id: string | null;
  /** Folder in the notebook tree; null (or a deleted folder) = the tree root. */
  folder_id: string | null;
  pinned: boolean;
  todo_id: string | null;
  event_id: string | null;
  created_at: number;
  updated_at: number;
}

/**
 * A list row: everything but the (potentially large) document. From `listNotes`, `plain_text` is only a
 * snippet-sized excerpt of the body (around the first search match, when searching).
 */
export type NoteSummary = Omit<Note, "content">;

export type NoteFilter =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "unfiled" }
  | { kind: "subject"; id: string }
  /** A folder and everything nested under it. */
  | { kind: "folder"; id: string };

export type NotePatch = Partial<Pick<Note, "title" | "content" | "plain_text" | "subject_id" | "folder_id" | "pinned" | "todo_id" | "event_id">>;

export interface NoteCounts { all: number; pinned: number; unfiled: number; bySubject: Record<string, number> }

interface NoteRow extends Omit<Note, "pinned"> { pinned: number }

const SUMMARY_COLS = "id, title, plain_text, subject_id, folder_id, pinned, todo_id, event_id, created_at, updated_at";
const ALL_COLS = `${SUMMARY_COLS}, content`;
const LIVE_SUBJECTS = "SELECT id FROM subjects WHERE deleted_at IS NULL";
/** Characters of body text a list row carries (the snippet shows ~180). */
const EXCERPT = 300;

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
    let cte = "";
    if (filter.kind === "folder") {
      args.push(filter.id);
      cte = `WITH RECURSIVE sub(id) AS (SELECT $1 UNION SELECT f.id FROM note_folders f JOIN sub ON f.parent_id = sub.id WHERE f.deleted_at IS NULL) `;
      where.push("folder_id IN (SELECT id FROM sub)");
    }
    if (filter.kind === "pinned") where.push("pinned = 1");
    else if (filter.kind === "unfiled") where.push(`(subject_id IS NULL OR subject_id NOT IN (${LIVE_SUBJECTS}))`);
    else if (filter.kind === "subject") { args.push(filter.id); where.push(`subject_id = $${args.length}`); }
    const q = search.trim();
    // The list only shows a snippet: don't ship every note's whole body across IPC.
    let excerpt = `substr(plain_text, 1, ${EXCERPT})`;
    if (q) {
      args.push(likeArg(q));
      where.push(`(title LIKE $${args.length} ESCAPE '\\' OR plain_text LIKE $${args.length} ESCAPE '\\')`);
      args.push(q.toLowerCase());
      const at = `instr(lower(plain_text), $${args.length})`;
      excerpt = `CASE WHEN ${at} > 60 THEN '…' || substr(plain_text, ${at} - 30, ${EXCERPT}) ELSE ${excerpt} END`;
    }
    const cols = SUMMARY_COLS.replace("plain_text", `${excerpt} AS plain_text`);
    const rows = await (await db()).select<(Omit<NoteSummary, "pinned"> & { pinned: number })[]>(
      `${cte}SELECT ${cols} FROM notes WHERE ${where.join(" AND ")} ORDER BY pinned DESC, updated_at DESC`, args);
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

export interface NoteInput { subjectId?: string | null; folderId?: string | null; todoId?: string | null; eventId?: string | null; title?: string }

export async function createNote(input: NoteInput = {}): Promise<Note> {
  const t = now();
  const note: Note = {
    id: newId(), title: input.title ?? "", content: "", plain_text: "",
    subject_id: input.subjectId ?? null, folder_id: input.folderId ?? null, pinned: false, todo_id: input.todoId ?? null, event_id: input.eventId ?? null,
    created_at: t, updated_at: t,
  };
  await serial(async () => (await db()).execute(
    `INSERT INTO notes (id, title, content, plain_text, subject_id, folder_id, pinned, todo_id, event_id, created_at, updated_at)
     VALUES ($1, $2, '', '', $3, $4, 0, $5, $6, $7, $7)`,
    [note.id, note.title, note.subject_id, note.folder_id, note.todo_id, note.event_id, t]));
  emitNotesChanged();
  return note;
}

/**
 * Patch a note. Content edits bump `updated_at` (returned); pin toggles alone do not,
 * so pinning never reshuffles the "recent" order. `touch: false` saves without bumping
 * (e.g. only fold state changed).
 */
export async function updateNote(id: string, patch: NotePatch, { touch = true }: { touch?: boolean } = {}): Promise<number | null> {
  const keys = (Object.keys(patch) as (keyof NotePatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return null;
  const vals: unknown[] = keys.map((k) => (k === "pinned" ? (patch.pinned ? 1 : 0) : patch[k]));
  const sets = keys.map((k, i) => `${k} = $${i + 1}`);
  const bump = touch && keys.some((k) => k !== "pinned");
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

/** Put a note in a folder (null = tree root). Doesn't bump `updated_at`, so moving never reshuffles "recent". */
export async function moveNote(noteId: string, folderId: string | null): Promise<void> {
  await serial(async () => (await db()).execute("UPDATE notes SET folder_id = $1 WHERE id = $2", [folderId, noteId]));
  emitNotesChanged();
}

/** Every live note's id, title and folder: feeds the notebook tree and the editor breadcrumb. */
export type NoteStub = Pick<NoteSummary, "id" | "title" | "folder_id" | "pinned" | "updated_at">;
export function listNoteStubs(): Promise<NoteStub[]> {
  return serial(async () => (await (await db()).select<(Omit<NoteStub, "pinned"> & { pinned: number })[]>(
    "SELECT id, title, folder_id, pinned, updated_at FROM notes WHERE deleted_at IS NULL ORDER BY title COLLATE NOCASE, created_at")).map(toNote));
}

// ---- folders -----------------------------------------------------------------------------------------

export interface Folder {
  id: string;
  name: string;
  /** null = top level (or the parent was deleted elsewhere: treat as top level). */
  parent_id: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export function listFolders(): Promise<Folder[]> {
  return serial(async () => (await db()).select<Folder[]>(
    "SELECT id, name, parent_id, sort_order, created_at, updated_at FROM note_folders WHERE deleted_at IS NULL ORDER BY sort_order, name COLLATE NOCASE"));
}

/** Notes directly in each live folder (not counting subfolders). */
export function folderNoteCounts(): Promise<Record<string, number>> {
  return serial(async () => {
    const rows = await (await db()).select<{ folder_id: string; n: number }[]>(
      `SELECT folder_id, COUNT(*) AS n FROM notes WHERE deleted_at IS NULL AND folder_id IN
       (SELECT id FROM note_folders WHERE deleted_at IS NULL) GROUP BY folder_id`);
    return Object.fromEntries(rows.map((r) => [r.folder_id, r.n]));
  });
}

async function siblingsOf(parentId: string | null): Promise<Folder[]> {
  return (await db()).select<Folder[]>(
    `SELECT id, name, parent_id, sort_order, created_at, updated_at FROM note_folders
     WHERE deleted_at IS NULL AND parent_id IS $1 ORDER BY sort_order, name COLLATE NOCASE`, [parentId]);
}

export async function createFolder(name: string, parentId: string | null = null): Promise<Folder> {
  const folder = await serial(async () => {
    const sibs = await siblingsOf(parentId);
    const t = now();
    const f: Folder = {
      id: newId(), name: name.trim() || "Untitled folder", parent_id: parentId,
      sort_order: (sibs[sibs.length - 1]?.sort_order ?? 0) + 1, created_at: t, updated_at: t,
    };
    await (await db()).execute(
      "INSERT INTO note_folders (id, name, parent_id, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)",
      [f.id, f.name, f.parent_id, f.sort_order, t]);
    return f;
  });
  emitNotesChanged();
  return folder;
}

export async function renameFolder(id: string, name: string): Promise<void> {
  const n = name.trim();
  if (!n) return;
  await serial(async () => (await db()).execute("UPDATE note_folders SET name = $1, updated_at = $2 WHERE id = $3", [n, now(), id]));
  emitNotesChanged();
}

/** True when `id` is `ancestorId` or nested anywhere under it. */
async function isWithin(id: string | null, ancestorId: string): Promise<boolean> {
  const d = await db();
  for (let cur = id, guard = 0; cur && guard < 256; guard++) {
    if (cur === ancestorId) return true;
    const rows = await d.select<{ parent_id: string | null }[]>("SELECT parent_id FROM note_folders WHERE id = $1", [cur]);
    cur = rows[0]?.parent_id ?? null;
  }
  return false;
}

/**
 * Reparent and/or reorder a folder. With `beforeId` it lands just before that sibling, otherwise last.
 * Moving a folder into itself or one of its descendants is refused (returns false).
 */
export async function moveFolder(id: string, parentId: string | null, beforeId: string | null = null): Promise<boolean> {
  const ok = await serial(async () => {
    if (parentId && await isWithin(parentId, id)) return false;
    const sibs = (await siblingsOf(parentId)).filter((f) => f.id !== id);
    const at = beforeId ? sibs.findIndex((f) => f.id === beforeId) : -1;
    const order = [...sibs];
    order.splice(at < 0 ? order.length : at, 0, { id } as Folder);
    const d = await db();
    const t = now();
    // Renumber the whole sibling list: a handful of rows, and it never runs out of gaps.
    for (let i = 0; i < order.length; i++) {
      if (order[i].id === id) {
        await d.execute("UPDATE note_folders SET parent_id = $1, sort_order = $2, updated_at = $3 WHERE id = $4", [parentId, i + 1, t, id]);
      } else if (order[i].sort_order !== i + 1) {
        await d.execute("UPDATE note_folders SET sort_order = $1 WHERE id = $2", [i + 1, order[i].id]);
      }
    }
    return true;
  });
  if (ok) emitNotesChanged();
  return ok;
}

/** What `deleteFolder` changed, so `restoreFolder` can put it back exactly. */
export interface DeletedFolder { id: string; noteIds: string[]; folderIds: string[] }

/** Soft delete a folder; its notes and subfolders move up to its parent. Undo with `restoreFolder`. */
export async function deleteFolder(id: string): Promise<DeletedFolder> {
  const out = await serial(async () => {
    const d = await db();
    const rows = await d.select<{ parent_id: string | null }[]>("SELECT parent_id FROM note_folders WHERE id = $1", [id]);
    const parent = rows[0]?.parent_id ?? null;
    const noteIds = (await d.select<{ id: string }[]>("SELECT id FROM notes WHERE folder_id = $1 AND deleted_at IS NULL", [id])).map((r) => r.id);
    const folderIds = (await d.select<{ id: string }[]>("SELECT id FROM note_folders WHERE parent_id = $1 AND deleted_at IS NULL", [id])).map((r) => r.id);
    const t = now();
    await d.execute("UPDATE notes SET folder_id = $1 WHERE folder_id = $2 AND deleted_at IS NULL", [parent, id]);
    await d.execute("UPDATE note_folders SET parent_id = $1, updated_at = $2 WHERE parent_id = $3 AND deleted_at IS NULL", [parent, t, id]);
    await d.execute("UPDATE note_folders SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, id]);
    return { id, noteIds, folderIds };
  });
  emitNotesChanged();
  return out;
}

export async function restoreFolder(del: DeletedFolder): Promise<void> {
  await serial(async () => {
    const d = await db();
    const t = now();
    await d.execute("UPDATE note_folders SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [t, del.id]);
    for (const n of del.noteIds) await d.execute("UPDATE notes SET folder_id = $1 WHERE id = $2", [del.id, n]);
    // A child moved since the delete (e.g. under a folder that is now the restored folder's ancestor) would
    // form a cycle if pulled back in: leave it where it is.
    for (const f of del.folderIds) {
      if (await isWithin(del.id, f)) continue;
      await d.execute("UPDATE note_folders SET parent_id = $1, updated_at = $2 WHERE id = $3", [del.id, t, f]);
    }
  });
  emitNotesChanged();
}
