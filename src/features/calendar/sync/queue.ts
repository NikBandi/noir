/**
 * Offline push queue, persisted in the settings table (`calendar.syncQueue`). One entry per event:
 * the flush pushes the event's *current* local state, so repeated edits collapse into one request.
 * `version` bumps on every enqueue, so an entry edited while its push was in flight stays queued.
 */
import { getSetting, setSetting } from "../../../lib/settings";
import type { EventFields } from "./mapping";

export interface QueueItem {
  eventId: string;
  /** The local change was an undo of a delete: if the remote copy is gone, create it again. */
  restore?: boolean;
  attempts: number;
  nextAt: number;
  version: number;
  error?: string;
  /**
   * The synced fields as of the last sync, before the first queued local edit. Conflicts are judged
   * against it: the remote copy only conflicts when those fields changed there, not on every etag bump.
   */
  base?: EventFields;
}

const KEY = "calendar.syncQueue";
let items: Map<string, QueueItem> | null = null;
let loading: Promise<Map<string, QueueItem>> | null = null;
const listeners = new Set<(n: number) => void>();

async function load(): Promise<Map<string, QueueItem>> {
  if (items) return items;
  if (!loading) {
    loading = getSetting<QueueItem[]>(KEY, [])
      .catch(() => [] as QueueItem[])
      .then((list) => {
        items = new Map((Array.isArray(list) ? list : []).filter((i) => i?.eventId).map((i) => [i.eventId, i]));
        return items;
      });
  }
  return loading;
}

function persist(m: Map<string, QueueItem>) {
  listeners.forEach((fn) => fn(m.size));
  return setSetting(KEY, [...m.values()]).catch(() => {});
}

export function onQueueSize(fn: (n: number) => void): () => void {
  listeners.add(fn);
  void load().then((m) => fn(m.size));
  return () => { listeners.delete(fn); };
}

/** `base`: the synced fields before this edit; kept from the first edit while an entry is queued. */
export async function enqueue(eventId: string, restore = false, base?: EventFields): Promise<void> {
  const m = await load();
  const cur = m.get(eventId);
  m.set(eventId, {
    eventId,
    restore: restore || cur?.restore || undefined,
    attempts: 0,
    nextAt: 0,
    version: (cur?.version ?? 0) + 1,
    base: cur ? cur.base : base,
  });
  await persist(m);
}

/** The remote copy now matches `base` (a push landed, or a non-conflicting remote change was absorbed). */
export async function rebase(eventId: string, base: EventFields): Promise<void> {
  const m = await load();
  const cur = m.get(eventId);
  if (!cur) return;
  m.set(eventId, { ...cur, base });
  await persist(m);
}

export async function queued(): Promise<QueueItem[]> {
  return [...(await load()).values()];
}

export async function pendingIds(): Promise<Set<string>> {
  return new Set((await load()).keys());
}

/** Remove the entry; with `version`, only if nothing was enqueued for it since. */
export async function dequeue(eventId: string, version?: number): Promise<void> {
  const m = await load();
  const cur = m.get(eventId);
  if (!cur || (version !== undefined && cur.version !== version)) return;
  m.delete(eventId);
  await persist(m);
}

export async function retryLater(eventId: string, version: number, nextAt: number, error: string): Promise<void> {
  const m = await load();
  const cur = m.get(eventId);
  if (!cur || cur.version !== version) return;
  m.set(eventId, { ...cur, attempts: cur.attempts + 1, nextAt, error });
  await persist(m);
}
