/**
 * Today's card layout model (setting "today.layout").
 *
 *   { columns: string[][], count: "auto" | 1 | 2 | 3, widths?: number[] }
 *
 * `columns` is the saved arrangement: every known card id placed explicitly in a column (hidden cards keep their
 * place). `count` is the user's column choice; "auto" picks 1–3 from the grid width. `widths` are fr ratios per
 * column, set by dragging the gutters, used only when the saved arrangement is shown at its own column count.
 *
 * When fewer columns fit than are saved, saved columns are stacked into the visible ones in order
 * (see `stackInto`); the saved arrangement is untouched, so widening the window restores it.
 * `null` (never customized) migrates from the legacy flat order "today.cardOrder", dealt round-robin.
 */
import { useEffect, useState } from "react";
import { getSetting, setSetting } from "../../lib/settings";

export const CARD_IDS = ["focus", "doing", "note", "tasks", "upnext", "timeline"] as const;
const KNOWN: readonly string[] = CARD_IDS;

export type ColumnCount = "auto" | 1 | 2 | 3;
export type TodayLayout = { columns: string[][]; count: ColumnCount; widths?: number[] };

/* ---- store ---- */
let value: TodayLayout | null = null;
let legacyOrder: string[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function sanitize(v: unknown): TodayLayout | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Partial<TodayLayout>;
  const columns = Array.isArray(o.columns) ? o.columns.filter(Array.isArray).map((c) => c.filter((x): x is string => typeof x === "string")) : [];
  const count: ColumnCount = o.count === 1 || o.count === 2 || o.count === 3 ? o.count : "auto";
  const widths = Array.isArray(o.widths) && o.widths.every((w) => typeof w === "number" && w > 0) ? o.widths : undefined;
  return { columns: columns.slice(0, 3), count, widths };
}

export function useLayout(): { layout: TodayLayout | null; loaded: boolean } {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    subs.add(f);
    loading ??= Promise.all([getSetting<unknown>("today.layout", null), getSetting<string[]>("today.cardOrder", [])]).then(
      ([l, order]) => { value = sanitize(l); legacyOrder = Array.isArray(order) ? order : []; loaded = true; emit(); },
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

export function dealInto(order: readonly string[], n: number): string[][] {
  const cols: string[][] = Array.from({ length: n }, () => []);
  normalize([[...order]])[0].forEach((id, i) => cols[i % n].push(id));
  return cols;
}

/** The arrangement to show before any column is chosen: saved columns, else the legacy order (or default) dealt into n. */
export function baseColumns(layout: TodayLayout | null, n: number): string[][] {
  if (layout?.columns.length) return normalize(layout.columns);
  return dealInto(layout ? KNOWN : legacyOrder, n);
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
  if (c === "auto") { saveLayout({ columns: from, count: "auto", widths: value?.widths }); return; }
  saveLayout({ columns: stackInto(from, c).cols, count: c, widths: from.length === c ? value?.widths : undefined });
}
/** Default order, dealt into however many columns fit, auto count, equal widths. */
export const resetLayout = () => saveLayout({ columns: [], count: "auto" });
