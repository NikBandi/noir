/**
 * Today's card layout model (setting "today.layout").
 *
 *   { columns: string[][], count: 2 | 3, widths?: number[] }
 *
 * `columns` is the saved arrangement: every known card id placed explicitly in a column (hidden cards keep their
 * place). `count` is the user's column choice (2 or 3; narrow windows show fewer). `widths` are fr ratios per
 * column, set by dragging the gutters, used only when the saved arrangement is shown at its own column count.
 *
 * When fewer columns fit than are saved, saved columns are stacked into the visible ones in order
 * (see `stackInto`); the saved arrangement is untouched, so widening the window restores it.
 * `null` (never customized) shows DEFAULT_COLUMNS.
 */
import { useEffect, useState } from "react";
import { getSetting, setSetting } from "../../lib/settings";

export const CARD_IDS = ["doing", "note", "tasks", "timeline"] as const;
const KNOWN: readonly string[] = CARD_IDS;
/** The default arrangement: tasks, in progress and quick note | timeline. */
export const DEFAULT_COLUMNS: string[][] = [["tasks", "doing", "note"], ["timeline"]];

export type ColumnCount = 2 | 3;
export const DEFAULT_COUNT: ColumnCount = 2;
export type TodayLayout = { columns: string[][]; count: ColumnCount; widths?: number[] };

/* ---- store ---- */
let value: TodayLayout | null = null;
let loaded = false;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function sanitize(v: unknown): TodayLayout | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Partial<TodayLayout>;
  const columns = Array.isArray(o.columns) ? o.columns.filter(Array.isArray).map((c) => c.filter((x): x is string => typeof x === "string")) : [];
  const count: ColumnCount = o.count === 3 ? 3 : o.count === 2 ? 2 : DEFAULT_COUNT; // only 2 or 3 columns now
  const widths = Array.isArray(o.widths) && o.widths.every((w) => typeof w === "number" && w > 0) ? o.widths : undefined;
  return { columns: columns.slice(0, 3), count, widths };
}

export function useLayout(): { layout: TodayLayout | null; loaded: boolean } {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    subs.add(f);
    loading ??= Promise.all([getSetting<unknown>("today.layout", null), getSetting<boolean>("today.layoutV2", false)]).then(
      ([l, v2]) => {
        // One-time move to the new default layout (Focus and Up next cards were removed).
        if (!v2) { value = { columns: DEFAULT_COLUMNS, count: DEFAULT_COUNT }; void setSetting("today.layout", value); void setSetting("today.layoutV2", true); }
        else value = sanitize(l);
        loaded = true; emit(); },
      () => { loaded = true; emit(); });
    return () => { subs.delete(f); };
  }, []);
  return { layout: value, loaded };
}
export const getLayout = () => value;
export function saveLayout(next: TodayLayout | null) {
  value = next;
  emit();
  void setSetting("today.layout", next);
}

/* ---- pure helpers ---- */

/** Known ids only, each once; cards missing from the arrangement go to the shortest column. */
export function normalize(cols: string[][]): string[][] {
  const seen = new Set<string>();
  const out = cols.map((c) => c.filter((id) => KNOWN.includes(id) && !seen.has(id) && !!seen.add(id)));
  if (!out.length) out.push([]);
  for (const id of KNOWN) {
    if (seen.has(id)) continue;
    const shortest = out.reduce((best, c, i) => (c.length < out[best].length ? i : best), 0);
    out[shortest].push(id);
  }
  return out;
}

/** The arrangement to show: saved columns, else the default stacked into n. */
export function baseColumns(layout: TodayLayout | null, n: number): string[][] {
  if (layout?.columns.length) return normalize(layout.columns);
  return stackInto(DEFAULT_COLUMNS, n).cols;
}

/**
 * Show `cols` in `d` columns. More saved than shown: saved column i is stacked into shown column ⌊i·d/n⌋ (order kept).
 * Fewer: pad with empty columns. `groups[j]` lists the saved column indices that make up shown column j.
 */
export function stackInto(cols: string[][], d: number): { cols: string[][]; groups: number[][] } {
  const n = cols.length;
  if (n <= d) {
    return { cols: Array.from({ length: d }, (_, j) => [...(cols[j] ?? [])]), groups: Array.from({ length: d }, (_, j) => [j]) };
  }
  const out: string[][] = Array.from({ length: d }, () => []);
  const groups: number[][] = Array.from({ length: d }, () => []);
  cols.forEach((c, i) => { const j = Math.floor((i * d) / n); out[j].push(...c); groups[j].push(i); });
  return { cols: out, groups };
}

/** Move `id` into shown column `col`, before `beforeId` (null: end). Returns the same array if nothing changes. */
export function moveCard(cols: string[][], id: string, col: number, beforeId: string | null): string[][] {
  const from = cols.findIndex((c) => c.includes(id));
  if (from === col) {
    const c = cols[col], i = c.indexOf(id);
    const next = c[i + 1] ?? null;
    if (next === beforeId) return cols;
  }
  const out = cols.map((c) => c.filter((x) => x !== id));
  const target = out[col];
  const at = beforeId ? target.indexOf(beforeId) : -1;
  target.splice(at < 0 ? target.length : at, 0, id);
  return out;
}

/**
 * Turn a shown arrangement (after moving `active`) back into saved columns. Every other card keeps its saved column;
 * the moved card joins the saved column of its neighbour (next, else previous), or the group's last column when the
 * shown column is otherwise empty.
 */
export function toSaved(shown: string[][], base: string[][], groups: number[][], active: string): string[][] {
  const savedOf = new Map<string, number>();
  base.forEach((c, i) => c.forEach((id) => savedOf.set(id, i)));
  shown.forEach((c, j) => {
    const i = c.indexOf(active);
    if (i < 0) return;
    const next = c.slice(i + 1).find((x) => x !== active), prev = c.slice(0, i).reverse().find((x) => x !== active);
    const via = next ?? prev;
    savedOf.set(active, via !== undefined && savedOf.has(via) ? savedOf.get(via)! : groups[j][groups[j].length - 1]);
  });
  const n = Math.max(base.length, ...[...savedOf.values()].map((v) => v + 1));
  const out: string[][] = Array.from({ length: n }, () => []);
  shown.flat().forEach((id) => out[savedOf.get(id) ?? n - 1].push(id));
  return out;
}

export const equalWidths = (n: number) => Array.from({ length: n }, () => 1);

/** The base arrangement CardGrid is showing right now (derived when nothing is saved yet). */
export const liveView = { base: [] as string[][] };

export function setColumnCount(c: ColumnCount) {
  const from = value?.columns.length ? normalize(value.columns) : liveView.base;
  saveLayout({ columns: fillEmptyColumns(stackInto(from, c).cols), count: c, widths: from.length === c ? value?.widths : undefined });
}

/**
 * Adding a column pads with an empty one, which shows as a blank stretch (drop zones only appear while dragging).
 * Give each empty column the last card of the fullest column, placed just after it: the default 2-column layout
 * becomes tasks + in progress | quick note | timeline.
 */
export function fillEmptyColumns(cols: string[][]): string[][] {
  const out = cols.map((col) => [...col]);
  for (let guard = out.length; guard > 0; guard--) {
    const empty = out.findIndex((col) => col.length === 0);
    if (empty === -1) break;
    const fullest = out.reduce((best, col) => (col.length > best.length ? col : best), out[0]);
    if (fullest.length < 2) break;
    const card = fullest.pop()!;
    out.splice(empty, 1);
    out.splice(out.indexOf(fullest) + 1, 0, [card]);
  }
  return out;
}
/** Back to the default arrangement: 2 columns, equal widths. */
export const resetLayout = () => saveLayout({ columns: DEFAULT_COLUMNS, count: DEFAULT_COUNT });
