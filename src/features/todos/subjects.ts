/** Subjects (School / Work / Personal …) and tags. Shared by Todos, Calendar and Notes. */
import { db, newId, now } from "../../lib/db";
import { emitTodosChanged } from "./repo";

export interface Subject { id: string; name: string; color: string; sort_order: number }
export interface Tag { id: string; name: string; color: string }

export async function listSubjects(): Promise<Subject[]> {
  return (await db()).select<Subject[]>("SELECT id, name, color, sort_order FROM subjects WHERE deleted_at IS NULL ORDER BY sort_order, created_at");
}

export async function createSubject(name: string, color = "gray"): Promise<Subject> {
  const d = await db();
  const max = await d.select<{ m: number | null }[]>("SELECT MAX(sort_order) AS m FROM subjects WHERE deleted_at IS NULL");
  const sub: Subject = { id: newId(), name: name.trim(), color, sort_order: (max[0]?.m ?? 0) + 1 };
  const t = now();
  await d.execute("INSERT INTO subjects (id, name, color, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)",
    [sub.id, sub.name, sub.color, sub.sort_order, t]);
  emitTodosChanged();
  return sub;
}

export async function updateSubject(id: string, patch: Partial<Pick<Subject, "name" | "color" | "sort_order">>): Promise<void> {
  const keys = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  const vals: unknown[] = keys.map((k) => patch[k]);
  vals.push(now(), id);
  await (await db()).execute(
    `UPDATE subjects SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = $${vals.length - 1} WHERE id = $${vals.length}`, vals);
  emitTodosChanged();
}

/** Soft-delete; its todos become subject-less. */
export async function deleteSubject(id: string): Promise<void> {
  const d = await db();
  const t = now();
  await d.execute("UPDATE subjects SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, id]);
  await d.execute("UPDATE todos SET subject_id = NULL, updated_at = $1 WHERE subject_id = $2", [t, id]);
  emitTodosChanged();
}

export async function listTags(): Promise<Tag[]> {
  return (await db()).select<Tag[]>("SELECT id, name, color FROM tags WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE");
}

/** Returns the existing live tag with this name (case-insensitive) or creates it. */
export async function ensureTag(name: string, color = "gray"): Promise<Tag> {
  const d = await db();
  const clean = name.trim().replace(/^#/, "");
  const found = await d.select<Tag[]>("SELECT id, name, color FROM tags WHERE deleted_at IS NULL AND name = $1 COLLATE NOCASE", [clean]);
  if (found[0]) return found[0];
  const tag: Tag = { id: newId(), name: clean, color };
  const t = now();
  await d.execute("INSERT INTO tags (id, name, color, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)", [tag.id, tag.name, tag.color, t]);
  emitTodosChanged();
  return tag;
}

export async function updateTag(id: string, patch: Partial<Pick<Tag, "name" | "color">>): Promise<void> {
  const keys = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  const vals: unknown[] = keys.map((k) => patch[k]);
  vals.push(now(), id);
  await (await db()).execute(
    `UPDATE tags SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = $${vals.length - 1} WHERE id = $${vals.length}`, vals);
  emitTodosChanged();
}

export async function deleteTag(id: string): Promise<void> {
  const d = await db();
  await d.execute("UPDATE tags SET deleted_at = $1, updated_at = $1 WHERE id = $2", [now(), id]);
  await d.execute("DELETE FROM todo_tags WHERE tag_id = $1", [id]);
  emitTodosChanged();
}
