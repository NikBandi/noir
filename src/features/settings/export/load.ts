/** Reads live (not deleted) data for export, and builds the files. Writing happens in Rust (src-tauri/src/export.rs). */
import { invoke } from "@tauri-apps/api/core";
import { bool, db } from "../../../lib/db";
import { listFolders } from "../../notes/repo";
import { listTodos } from "../../todos/repo";
import { listSubjects, listTags } from "../../todos/subjects";
import { listRepeats } from "../../todos/repeats";
import { describeRule } from "../../todos/repeatRule";
import { notesToMarkdown, type ExportFile, type MdNote } from "./markdown";
import { tasksToCsv } from "./csv";
import { eventsToIcs, type IcsEvent } from "./ics";
import { toJson } from "./json";

export type { ExportFile };

async function loadNotes(): Promise<MdNote[]> {
  const rows = await (await db()).select<(Omit<MdNote, "pinned"> & { pinned: number; subject_id: string | null })[]>(
    `SELECT id, title, content, folder_id, subject_id, pinned, created_at, updated_at FROM notes
     WHERE deleted_at IS NULL ORDER BY title COLLATE NOCASE, created_at`);
  return rows.map((r) => ({ ...r, pinned: bool(r.pinned) }));
}

type EventRow = IcsEvent & Record<string, unknown>;
async function loadEvents(): Promise<EventRow[]> {
  const rows = await (await db()).select<(Omit<EventRow, "all_day"> & { all_day: number })[]>(
    `SELECT id, title, description, location, start_at, end_at, all_day, source, calendar_id, subject_id, todo_id, created_at, updated_at
     FROM events WHERE deleted_at IS NULL ORDER BY start_at`);
  return rows.map((r) => ({ ...r, all_day: bool(r.all_day) }) as EventRow);
}

/** Calendar names and colours only: no sync tokens (OAuth tokens live in the OS keychain, never here). */
function loadCalendars(): Promise<Record<string, unknown>[]> {
  return db().then((d) => d.select<Record<string, unknown>[]>(
    "SELECT id, account_id, provider, name, color, visible, is_primary, can_write FROM calendars WHERE deleted_at IS NULL"));
}

export async function notesFiles(): Promise<ExportFile[]> {
  const [notes, folders] = await Promise.all([loadNotes(), listFolders()]);
  return notesToMarkdown(notes, folders);
}

export async function tasksCsv(): Promise<{ csv: string; count: number }> {
  const [todos, subjects, tags, repeats] = await Promise.all([listTodos(), listSubjects(), listTags(), listRepeats()]);
  const csv = tasksToCsv(todos, { subjects, tags, repeats: repeats.map((r) => ({ id: r.id, label: describeRule(r) })) });
  return { csv, count: todos.length };
}

export async function calendarIcs(): Promise<{ ics: string; count: number }> {
  const events = await loadEvents();
  return { ics: eventsToIcs(events), count: events.length };
}

/** Notes as Markdown, tasks.csv, calendar.ics and noir.json (the full dump). */
export async function everythingFiles(): Promise<ExportFile[]> {
  const [notes, folders, todos, tags, subjects, repeats, events, calendars] = await Promise.all([
    loadNotes(), listFolders(), listTodos(), listTags(), listSubjects(), listRepeats(), loadEvents(), loadCalendars(),
  ]);
  const repeatLabels = repeats.map((r) => ({ id: r.id, label: describeRule(r) }));
  return [
    ...notesToMarkdown(notes, folders, { under: "notes" }).map((f) => ({ ...f, path: `notes/${f.path}` })),
    { path: "tasks.csv", contents: tasksToCsv(todos, { subjects, tags, repeats: repeatLabels }) },
    { path: "calendar.ics", contents: eventsToIcs(events) },
    { path: "noir.json", contents: toJson({ notes, folders, todos, tags, subjects, repeats, events, calendars }) },
  ];
}

// Rust opens the dialog and writes where the user chose; each resolves to the path written, or null when
// the user cancelled.

/** Save one .csv, .ics, .md or .json file. */
export const saveExportFile = (kind: "csv" | "ics" | "md" | "json", defaultName: string, contents: string) =>
  invoke<string | null>("export_save_file", { kind, defaultName, contents });

/** Save `files` as one .zip holding a dated folder, optionally bundling local note media. */
export const saveExportZip = (defaultName: string, files: ExportFile[], includeNoteMedia = true) =>
  invoke<string | null>("export_save_zip", { defaultName, files, includeNoteMedia });

/** Write `files` into a new dated folder inside a folder the user picks. */
export const saveExportFolder = (files: ExportFile[]) => invoke<string | null>("export_save_folder", { files });
