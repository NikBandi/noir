/** Everything as one JSON file, with a format version so a later import can read it. Pure, no I/O. */

export const EXPORT_FORMAT_VERSION = 1;

type Row = Record<string, unknown>;

export interface JsonInput {
  notes: object[];
  folders: object[];
  /** Every live todo; subtasks (parent_id set) go to their own list. */
  todos: { parent_id?: string | null }[];
  tags: object[];
  subjects: object[];
  repeats: object[];
  events: object[];
  calendars: Row[];
}

/** Calendar fields that are safe to export. Sync tokens and anything else stay behind. */
const CALENDAR_KEYS = ["id", "account_id", "provider", "name", "color", "visible", "is_primary", "can_write", "created_at", "updated_at"];

const pick = (r: Row, keys: string[]) => Object.fromEntries(keys.filter((k) => k in r).map((k) => [k, r[k]]));

export function toJson(data: JsonInput, at: number = Date.now()): string {
  return JSON.stringify({
    format: "noir-export",
    version: EXPORT_FORMAT_VERSION,
    exported_at: new Date(at).toISOString(),
    notes: data.notes,
    folders: data.folders,
    todos: data.todos.filter((t) => !t.parent_id),
    subtasks: data.todos.filter((t) => !!t.parent_id),
    tags: data.tags,
    subjects: data.subjects,
    repeats: data.repeats,
    events: data.events,
    calendars: data.calendars.map((c) => pick(c, CALENDAR_KEYS)),
  }, null, 2);
}
