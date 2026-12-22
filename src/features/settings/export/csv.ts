/** Tasks to CSV (RFC 4180), UTF-8 with a BOM so Excel reads accents correctly. Pure, no I/O. */

export interface CsvTask {
  id: string;
  title: string;
  stage: string;
  priority: number;
  subject_id: string | null;
  tag_ids: string[];
  due_date: string | null;
  done_at: number | null;
  /** The description. */
  notes: string;
  parent_id: string | null;
  repeat_id: string | null;
}

export interface CsvLookups {
  subjects: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  /** Repeat id to a readable rule, such as "Every weekday". */
  repeats: { id: string; label: string }[];
}

const STATUS: Record<string, string> = { todo: "To do", doing: "In progress", done: "Done" };
const PRIORITY: Record<number, string> = { 1: "High", 2: "Normal", 3: "Low" };
const HEADER = ["title", "status", "priority", "subject", "tags", "due date", "done at", "description", "parent title", "repeats"];

/**
 * One field, quoted only when it holds a comma, quote or line break. A field that a spreadsheet would read as
 * a formula (starting with = + - @, tab or CR) gets a leading ' so it opens as text.
 */
export function csvField(v: string | null | undefined): string {
  let s = v ?? "";
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function tasksToCsv(tasks: CsvTask[], look: CsvLookups): string {
  const name = (list: { id: string; name: string }[]) => new Map(list.map((x) => [x.id, x.name]));
  const subjects = name(look.subjects);
  const tags = name(look.tags);
  const repeats = new Map(look.repeats.map((r) => [r.id, r.label]));
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const rows = tasks.map((t) => [
    t.title,
    STATUS[t.stage] ?? t.stage,
    PRIORITY[t.priority] ?? String(t.priority),
    t.subject_id ? subjects.get(t.subject_id) ?? "" : "",
    t.tag_ids.map((id) => tags.get(id)).filter(Boolean).join("; "),
    t.due_date ?? "",
    t.done_at != null ? new Date(t.done_at).toISOString() : "",
    t.notes,
    t.parent_id ? titles.get(t.parent_id) ?? "" : "",
    t.repeat_id ? repeats.get(t.repeat_id) ?? "" : "",
  ]);
  return "\uFEFF" + [HEADER, ...rows].map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}
