/** Notes data layer. `content` is the TipTap JSON document (stringified); `plain_text` feeds search and snippets. */
import { invoke } from "@tauri-apps/api/core";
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
  | { kind: "subject"; id: string };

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

/** Turn free-text input into safe FTS5 prefix tokens (e.g. `"foo"* "bar"*`), or null if empty. */
function toFtsQuery(q: string): string | null {
  const tokens = q.match(/[\p{L}\p{N}]+/gu);
  if (!tokens?.length) return null;
  return tokens.map((t) => `"${t}"*`).join(" ");
}

/**
 * Live notes matching a view filter AND (optionally) a folder (that folder and everything nested under it),
 * optionally narrowed by a search over title + plain_text (FTS5-ranked with LIKE fallback). Pinned first.
 */
export function listNotes(filter: NoteFilter = { kind: "all" }, search = "", folderId: string | null = null): Promise<NoteSummary[]> {
  return serial(async () => {
    const baseWhere = ["n.deleted_at IS NULL"];
    const baseArgs: unknown[] = [];
    let cte = "";
    if (folderId) {
      baseArgs.push(folderId);
      cte = `WITH RECURSIVE sub(id) AS (SELECT $1 UNION SELECT f.id FROM note_folders f JOIN sub ON f.parent_id = sub.id WHERE f.deleted_at IS NULL) `;
      baseWhere.push("n.folder_id IN (SELECT id FROM sub)");
    }
    if (filter.kind === "pinned") baseWhere.push("n.pinned = 1");
    else if (filter.kind === "unfiled") baseWhere.push(`(n.subject_id IS NULL OR n.subject_id NOT IN (${LIVE_SUBJECTS}))`);
    else if (filter.kind === "subject") { baseArgs.push(filter.id); baseWhere.push(`n.subject_id = $${baseArgs.length}`); }
    const q = search.trim();
    const d = await db();
    // Try ranked FTS5 search first for word queries.
    const fts = q ? toFtsQuery(q) : null;
    if (fts) {
      try {
        const ftsArgs = [...baseArgs, fts, q.toLowerCase()];
        const ftsParam = `$${baseArgs.length + 1}`;
        const instrParam = `$${baseArgs.length + 2}`;
        const at = `instr(lower(n.plain_text), ${instrParam})`;
        const excerpt = `CASE WHEN ${at} > 60 THEN '…' || substr(n.plain_text, ${at} - 30, ${EXCERPT}) ELSE substr(n.plain_text, 1, ${EXCERPT}) END`;
        const cols = SUMMARY_COLS.split(", ").map((c) => (c === "plain_text" ? `${excerpt} AS plain_text` : `n.${c}`)).join(", ");
        const rows = await d.select<(Omit<NoteSummary, "pinned"> & { pinned: number })[]>(
          `${cte}SELECT ${cols} FROM notes_fts JOIN notes n ON n.id = notes_fts.note_id WHERE notes_fts MATCH ${ftsParam} AND ${baseWhere.join(" AND ")} ORDER BY n.pinned DESC, bm25(notes_fts), n.updated_at DESC`,
          ftsArgs,
        );
        return rows.map(toNote);
      } catch {
        // Fall through to LIKE/JS substring search below if FTS5 is unavailable or rejects a query.
      }
    }
    const where = [...baseWhere];
    const args = [...baseArgs];
    // The list only shows a snippet: don't ship every note's whole body across IPC.
    let excerpt = `substr(n.plain_text, 1, ${EXCERPT})`;
    // SQLite's LIKE / lower() fold ASCII only, so a query with non-ASCII letters ("É", "Ж") is matched in JS instead.
    const inJs = /[^\x00-\x7f]/.test(q);
    if (inJs) excerpt = "n.plain_text";
    else if (q) {
      args.push(likeArg(q));
      where.push(`(n.title LIKE $${args.length} ESCAPE '\\' OR n.plain_text LIKE $${args.length} ESCAPE '\\')`);
      args.push(q.toLowerCase());
      const at = `instr(lower(n.plain_text), $${args.length})`;
      excerpt = `CASE WHEN ${at} > 60 THEN '…' || substr(n.plain_text, ${at} - 30, ${EXCERPT}) ELSE ${excerpt} END`;
    }
    const cols = SUMMARY_COLS.split(", ").map((c) => (c === "plain_text" ? `${excerpt} AS plain_text` : `n.${c}`)).join(", ");
    const rows = await d.select<(Omit<NoteSummary, "pinned"> & { pinned: number })[]>(
      `${cte}SELECT ${cols} FROM notes n WHERE ${where.join(" AND ")} ORDER BY n.pinned DESC, n.updated_at DESC`, args);
    if (!inJs) return rows.map(toNote);
    const lq = q.toLocaleLowerCase();
    const out: NoteSummary[] = [];
    for (const r of rows) {
      const text = r.plain_text ?? "";
      const at = text.toLocaleLowerCase().indexOf(lq);
      if (at < 0 && !(r.title ?? "").toLocaleLowerCase().includes(lq)) continue;
      const plain_text = at + 1 > 60 ? "…" + text.slice(at - 30, at - 30 + EXCERPT) : text.slice(0, EXCERPT);
      out.push(toNote({ ...r, plain_text }));
    }
    return out;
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
  await serial(async () => (await db()).execute(`UPDATE notes SET ${sets.join(", ")} WHERE id = $${vals.length} AND deleted_at IS NULL`, vals)); // a late save never edits a trashed note
  emitNotesChanged();
  return bump ? t : null;
}

export const setNotePinned = (id: string, pinned: boolean) => updateNote(id, { pinned });

/** Soft delete. Undo with `restoreNote`. */
export async function deleteNote(id: string): Promise<void> {
  await serial(async () => (await db()).execute("UPDATE notes SET deleted_at = $1 WHERE id = $2", [now(), id]));
  emitNotesChanged();
}

/** Undelete a note. If its folder is gone (deleted or purged), it comes back at the top level. */
export async function restoreNote(id: string): Promise<void> {
  await serial(async () => {
    const d = await db();
    await d.execute("UPDATE notes SET deleted_at = NULL WHERE id = $1", [id]);
    await d.execute(
      "UPDATE notes SET folder_id = NULL WHERE id = $1 AND folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM note_folders WHERE deleted_at IS NULL)",
      [id]);
  });
  emitNotesChanged();
}

/** Put a note in a folder (null = tree root). Doesn't bump `updated_at`, so moving never reshuffles "recent". */
export async function moveNote(noteId: string, folderId: string | null): Promise<void> {
  // A folder deleted meanwhile (e.g. undoing a move after deleting its old folder) would hide the note: use the top level.
  await serial(async () => (await db()).execute(
    "UPDATE notes SET folder_id = (SELECT id FROM note_folders WHERE id = $1 AND deleted_at IS NULL) WHERE id = $2",
    [folderId, noteId]));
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

/** What `deleteFolder` stamped: the folder and the shared `deleted_at` of its whole batch. */
export interface DeletedFolder { id: string; at: number }

/** Every folder id under `id` (inclusive), following parent links over all rows. Cycle-safe. */
function subtreeIds(all: { id: string; parent_id: string | null }[], id: string, keep: (f: { id: string }) => boolean = () => true): string[] {
  const out = [id];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    for (const f of all) if (f.parent_id === out[i] && !seen.has(f.id) && keep(f)) { seen.add(f.id); out.push(f.id); }
  }
  return out;
}

const inList = (ids: string[], from = 1) => ids.map((_, i) => `$${i + from}`).join(", ");

/** What deleting a folder would take with it: subfolders (not counting itself) and notes, recursively. */
export function folderDeleteStats(id: string): Promise<{ folders: number; notes: number }> {
  return serial(async () => {
    const d = await db();
    const all = await d.select<{ id: string; parent_id: string | null }[]>("SELECT id, parent_id FROM note_folders WHERE deleted_at IS NULL");
    const ids = subtreeIds(all, id);
    const rows = await d.select<{ n: number }[]>(
      `SELECT COUNT(*) AS n FROM notes WHERE deleted_at IS NULL AND folder_id IN (${inList(ids)})`, ids);
    return { folders: ids.length - 1, notes: rows[0]?.n ?? 0 };
  });
}

/**
 * Soft delete a folder with everything in it (subfolders and notes, recursively). The whole subtree gets
 * one shared `deleted_at`, so `restoreFolder` brings back exactly that batch. Undo with `restoreFolder`.
 */
export async function deleteFolder(id: string): Promise<DeletedFolder> {
  const out = await serial(async () => {
    const d = await db();
    const all = await d.select<{ id: string; parent_id: string | null }[]>("SELECT id, parent_id FROM note_folders WHERE deleted_at IS NULL");
    const ids = subtreeIds(all, id);
    const t = now();
    await d.execute(`UPDATE notes SET deleted_at = $1 WHERE deleted_at IS NULL AND folder_id IN (${inList(ids, 2)})`, [t, ...ids]);
    await d.execute(`UPDATE note_folders SET deleted_at = $1, updated_at = $1 WHERE deleted_at IS NULL AND id IN (${inList(ids, 2)})`, [t, ...ids]);
    return { id, at: t };
  });
  emitNotesChanged();
  return out;
}

/** The batch a deleted folder belongs to: it plus deleted descendants stamped with the same time. */
async function folderBatch(id: string): Promise<{ at: number; ids: string[]; parent: string | null } | null> {
  const d = await db();
  const all = await d.select<{ id: string; parent_id: string | null; deleted_at: number | null }[]>(
    "SELECT id, parent_id, deleted_at FROM note_folders");
  const self = all.find((f) => f.id === id);
  if (!self || self.deleted_at == null) return null;
  const at = self.deleted_at;
  const byId = new Map(all.map((f) => [f.id, f]));
  const ids = subtreeIds(all, id, (f) => byId.get(f.id)?.deleted_at === at);
  return { at, ids, parent: self.parent_id };
}

/** Restore a deleted folder's batch (subtree + notes). If its old parent is gone, it comes back at the top level. */
export async function restoreFolder(del: DeletedFolder | string): Promise<void> {
  const id = typeof del === "string" ? del : del.id;
  await serial(async () => {
    const d = await db();
    const batch = await folderBatch(id);
    if (!batch) return;
    const t = now();
    const { at, ids } = batch;
    await d.execute(`UPDATE notes SET deleted_at = NULL WHERE deleted_at = $1 AND folder_id IN (${inList(ids, 2)})`, [at, ...ids]);
    await d.execute(`UPDATE note_folders SET deleted_at = NULL, updated_at = $1 WHERE id IN (${inList(ids, 2)})`, [t, ...ids]);
    if (batch.parent) {
      const p = await d.select<{ n: number }[]>("SELECT COUNT(*) AS n FROM note_folders WHERE id = $1 AND deleted_at IS NULL", [batch.parent]);
      // Parent gone, or re-parenting would close a cycle: land at the top level.
      if (!p[0]?.n || await isWithin(batch.parent, id)) await d.execute("UPDATE note_folders SET parent_id = NULL WHERE id = $1", [id]);
    }
  });
  emitNotesChanged();
}

// ---- trash -------------------------------------------------------------------------------------------

export const TRASH_DAYS = 30;

export interface TrashItem {
  kind: "note" | "folder";
  id: string;
  /** Note title or folder name. */
  name: string;
  deleted_at: number;
  /** Where it lived: "Personal / Work", or "" for the top level. */
  location: string;
  /** Folders only: what comes back with it. */
  folders?: number;
  notes?: number;
}

/**
 * Trashed notes and folders, newest first. A folder batch shows as one item (its root); notes that went
 * with a folder are inside that item, not listed separately.
 */
export function listTrash(): Promise<TrashItem[]> {
  return serial(async () => {
    const d = await db();
    const fs = await d.select<{ id: string; name: string; parent_id: string | null; deleted_at: number | null }[]>(
      "SELECT id, name, parent_id, deleted_at FROM note_folders");
    const notes = await d.select<{ id: string; title: string; folder_id: string | null; deleted_at: number }[]>(
      "SELECT id, title, folder_id, deleted_at FROM notes WHERE deleted_at IS NOT NULL");
    const byId = new Map(fs.map((f) => [f.id, f]));
    const path = (id: string | null) => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (let cur = id ? byId.get(id) : undefined; cur && !seen.has(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
        seen.add(cur.id);
        out.unshift(cur.name);
      }
      return out.join(" / ");
    };
    const items: TrashItem[] = [];
    for (const f of fs) {
      if (f.deleted_at == null) continue;
      const parent = f.parent_id ? byId.get(f.parent_id) : undefined;
      if (parent && parent.deleted_at === f.deleted_at) continue; // inside a batch
      const ids = new Set(subtreeIds(fs, f.id, (x) => byId.get(x.id)?.deleted_at === f.deleted_at));
      items.push({
        kind: "folder", id: f.id, name: f.name, deleted_at: f.deleted_at, location: path(f.parent_id),
        folders: ids.size - 1, notes: notes.filter((n) => n.deleted_at === f.deleted_at && n.folder_id && ids.has(n.folder_id)).length,
      });
    }
    for (const n of notes) {
      const folder = n.folder_id ? byId.get(n.folder_id) : undefined;
      if (folder && folder.deleted_at === n.deleted_at) continue; // went with its folder
      items.push({ kind: "note", id: n.id, name: n.title, deleted_at: n.deleted_at, location: path(n.folder_id) });
    }
    return items.sort((a, b) => b.deleted_at - a.deleted_at);
  });
}

/** A note whether or not it's deleted (for the read-only trash preview). */
export function getNoteAny(id: string): Promise<(Note & { deleted_at: number | null }) | null> {
  return serial(async () => {
    const rows = await (await db()).select<(NoteRow & { deleted_at: number | null })[]>(
      `SELECT ${ALL_COLS}, deleted_at FROM notes WHERE id = $1`, [id]);
    return rows[0] ? toNote(rows[0]) : null;
  });
}

/** Collect local media paths referenced by any note (live or trashed) and delete unreferenced files. */
function collectMediaPaths(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  const n = node as { type?: string; attrs?: { src?: unknown }; content?: unknown[] };
  if ((n.type === "noteImage" || n.type === "noteVideo") && typeof n.attrs?.src === "string" && n.attrs.src) {
    out.add(n.attrs.src);
  }
  if (Array.isArray(n.content)) {
    for (const child of n.content) collectMediaPaths(child, out);
  }
}

async function pruneUnusedNoteMedia(): Promise<void> {
  try {
    const rows = await (await db()).select<{ content: string }[]>("SELECT content FROM notes WHERE content != ''");
    const keep = new Set<string>();
    for (const r of rows) {
      try { collectMediaPaths(JSON.parse(r.content), keep); } catch { /* ignore legacy plain text */ }
    }
    await invoke("note_media_prune", { keepPaths: Array.from(keep) });
  } catch (err) {
    console.error("Failed to prune unused note media:", err);
  }
}

/** Permanently delete a trashed note, or a trashed folder with its batch. */
export async function purgeTrashItem(kind: "note" | "folder", id: string): Promise<void> {
  await serial(async () => {
    const d = await db();
    if (kind === "note") { await d.execute("DELETE FROM notes WHERE id = $1 AND deleted_at IS NOT NULL", [id]); return; }
    const batch = await folderBatch(id);
    if (!batch) return;
    await d.execute(`DELETE FROM notes WHERE deleted_at = $1 AND folder_id IN (${inList(batch.ids, 2)})`, [batch.at, ...batch.ids]);
    await d.execute(`DELETE FROM note_folders WHERE id IN (${inList(batch.ids)})`, batch.ids);
  });
  emitNotesChanged();
  void pruneUnusedNoteMedia();
}

/** Permanently delete everything in the trash, or only what was deleted before `before`. */
export async function emptyTrash(before?: number): Promise<void> {
  await serial(async () => {
    const d = await db();
    const cut = before ?? Number.MAX_SAFE_INTEGER;
    await d.execute("DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < $1", [cut]);
    await d.execute("DELETE FROM note_folders WHERE deleted_at IS NOT NULL AND deleted_at < $1", [cut]);
  });
  emitNotesChanged();
  void pruneUnusedNoteMedia();
}

/** Drop trash older than TRASH_DAYS. Run once at app start. */
export const purgeOldTrash = () => emptyTrash(now() - TRASH_DAYS * 86_400_000);
