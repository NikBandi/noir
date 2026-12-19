/**
 * Pure mapping between provider JSON (Google Calendar API v3, Microsoft Graph v1.0) and Noir event
 * fields. No I/O and nothing app-specific is imported, so this file runs under plain `node --test`
 * (see tests/calendarSync.test.ts). Keep it that way: explicit `.ts` import paths, no JSX, no enums.
 *
 * Time conventions match events.ts: epoch ms, `end_at` exclusive, all-day events span local
 * midnights (a one-day all-day event is [local 00:00, next local 00:00)).
 */
import { PALETTE, type ColorName } from "../../../lib/palette.ts";

export type RemoteProvider = "google" | "outlook";

/** The subset of a CalEvent that round-trips with a provider. */
export interface EventFields {
  title: string;
  description: string;
  location: string;
  start_at: number;
  end_at: number;
  all_day: boolean;
}

export type RemoteChange =
  | { remoteId: string; deleted: true }
  | { remoteId: string; deleted: false; etag: string | null; fields: EventFields };

export interface RemoteCalendar {
  remoteId: string;
  name: string;
  color: ColorName;
  isPrimary: boolean;
  canWrite: boolean;
  /** Whether the calendar starts visible in Noir. */
  visible: boolean;
}

// ---- dates ------------------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Local calendar date of an instant, 'YYYY-MM-DD'. */
export function localDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight of 'YYYY-MM-DD' (NaN if malformed). */
export function localMidnight(key: string): number {
  if (!DATE_KEY.test(key)) return NaN;
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

const utcDateKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** Local midnight of the day after `key`. */
const nextLocalMidnight = (key: string) => {
  const ms = localMidnight(key);
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
};

/** Normalize an all-day span so it always covers at least one whole local day. */
function allDaySpan(startKey: string, endKey: string | undefined): [number, number] {
  const start = localMidnight(startKey);
  let end = endKey ? localMidnight(endKey) : NaN;
  if (!(end > start)) end = nextLocalMidnight(startKey);
  return [start, end];
}

/** The local IANA zone (e.g. "Europe/Berlin"), or UTC if unknown. */
export function localTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

// ---- text ---------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", "#39": "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 32);
    if (lower.startsWith("#")) return String.fromCodePoint(parseInt(lower.slice(1), 10) || 32);
    return ENTITIES[lower] ?? m;
  });
}

const LOOKS_HTML = /<\/?[a-z][a-z0-9]*(\s[^>]*)?\/?>/i;

/** Provider descriptions are often HTML (Outlook always, Google sometimes). Noir edits plain text. */
export function htmlToText(input: string | null | undefined): string {
  if (!input) return "";
  if (!LOOKS_HTML.test(input)) return input.replace(/\r\n/g, "\n").trim();
  const text = input
    .replace(/\r\n?/g, "\n")
    .replace(/<(head|style|script|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|tr|h[1-6]|ul|ol|table|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const sameText = (a: string, b: string) => a.trim() === b.trim();

// ---- Google Calendar v3 -----------------------------------------------------------------------------------

export interface GoogleDateJson { date?: string; dateTime?: string; timeZone?: string }
export interface GoogleEventJson {
  id: string;
  status?: string;
  etag?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: GoogleDateJson;
  end?: GoogleDateJson;
}
export interface GoogleCalendarJson {
  id: string;
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole?: string;
  backgroundColor?: string;
  selected?: boolean;
  hidden?: boolean;
  deleted?: boolean;
}

/** Google event → change. Null when the payload has no usable time (skipped). */
export function googleToChange(e: GoogleEventJson): RemoteChange | null {
  if (!e?.id) return null;
  if (e.status === "cancelled") return { remoteId: e.id, deleted: true };
  const s = e.start, en = e.end;
  if (!s) return null;
  let start: number, end: number, allDay: boolean;
  if (s.date) {
    allDay = true;
    [start, end] = allDaySpan(s.date, en?.date);
  } else if (s.dateTime) {
    allDay = false;
    start = Date.parse(s.dateTime);
    end = en?.dateTime ? Date.parse(en.dateTime) : start;
  } else return null;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return {
    remoteId: e.id,
    deleted: false,
    etag: e.etag ?? null,
    fields: {
      title: e.summary ?? "",
      description: htmlToText(e.description),
      location: e.location ?? "",
      start_at: start,
      end_at: Math.max(end, start),
      all_day: allDay,
    },
  };
}

function googleTimes(f: EventFields, tz: string, withNulls: boolean) {
  if (f.all_day) {
    const startKey = localDateKey(f.start_at);
    let endKey = localDateKey(f.end_at);
    if (endKey <= startKey) endKey = localDateKey(nextLocalMidnight(startKey));
    const extra = withNulls ? { dateTime: null, timeZone: null } : {};
    return { start: { date: startKey, ...extra }, end: { date: endKey, ...extra } };
  }
  const extra = withNulls ? { date: null } : {};
  return {
    start: { dateTime: new Date(f.start_at).toISOString(), timeZone: tz, ...extra },
    end: { dateTime: new Date(Math.max(f.end_at, f.start_at)).toISOString(), timeZone: tz, ...extra },
  };
}

/** `id` (see `remoteCreateId`) makes the insert idempotent: a retry gets 409 instead of a duplicate. */
export function googleInsertBody(f: EventFields, tz: string = localTimeZone(), id?: string): Record<string, unknown> {
  return { ...(id ? { id } : {}), summary: f.title, description: f.description, location: f.location, ...googleTimes(f, tz, false) };
}

/** Only the fields that differ from the remote copy (null when nothing changed). */
export function googlePatchBody(remote: GoogleEventJson, f: EventFields, tz: string = localTimeZone()): Record<string, unknown> | null {
  const cur = googleToChange(remote);
  const body: Record<string, unknown> = {};
  const old = cur && !cur.deleted ? cur.fields : null;
  if (!old || old.title !== f.title) body.summary = f.title;
  if (!old || !sameText(old.description, f.description)) body.description = f.description;
  if (!old || old.location !== f.location) body.location = f.location;
  if (!old || !sameTimes(old, f)) Object.assign(body, googleTimes(f, tz, true));
  return Object.keys(body).length ? body : null;
}

export function googleCalendarToRemote(c: GoogleCalendarJson): RemoteCalendar | null {
  if (!c?.id || c.deleted) return null;
  if (c.accessRole === "freeBusyReader") return null;
  return {
    remoteId: c.id,
    name: c.summaryOverride || c.summary || c.id,
    color: nearestPaletteColor(c.backgroundColor),
    isPrimary: !!c.primary,
    canWrite: c.accessRole === "owner" || c.accessRole === "writer",
    visible: !c.hidden && (c.selected ?? !!c.primary),
  };
}

// ---- Microsoft Graph v1.0 ----------------------------------------------------------------------------------

export interface GraphDateJson { dateTime?: string; timeZone?: string }
export interface GraphEventJson {
  id: string;
  "@odata.etag"?: string;
  "@removed"?: { reason?: string };
  subject?: string;
  body?: { contentType?: string; content?: string };
  bodyPreview?: string;
  location?: { displayName?: string };
  start?: GraphDateJson;
  end?: GraphDateJson;
  isAllDay?: boolean;
  isCancelled?: boolean;
}
export interface GraphCalendarJson {
  id: string;
  name?: string;
  color?: string;
  hexColor?: string;
  isDefaultCalendar?: boolean;
  canEdit?: boolean;
}

/**
 * Graph dateTime ("2026-12-18T15:00:00.0000000") in the zone it names. Noir always asks for
 * `Prefer: outlook.timezone="UTC"`, so anything else is treated as UTC too.
 */
export function parseGraphDateTime(d: GraphDateJson | undefined): number {
  if (!d?.dateTime) return NaN;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(d.dateTime.trim());
  if (!m) return Date.parse(d.dateTime);
  const frac = m[2] ? m[2].slice(0, 4) : "";
  return Date.parse(`${m[1]}${frac}${m[3] ?? "Z"}`);
}

/**
 * All-day events are floating dates: Graph reports them at T00:00, so that date is the answer (rounding
 * would be a day off at UTC+13/+14). Anything not at midnight was shifted from another zone: round to
 * the nearest date.
 */
const graphAllDayKey = (d: GraphDateJson | undefined) => {
  const raw = d?.dateTime?.trim() ?? "";
  const m = /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00)?(?:\.0+)?)?(Z|[+-]00:?00)?$/.exec(raw);
  if (m && DATE_KEY.test(m[1])) return m[1];
  const ms = parseGraphDateTime(d);
  return Number.isFinite(ms) ? utcDateKey(ms + DAY_MS / 2) : "";
};

export function graphToChange(e: GraphEventJson): RemoteChange | null {
  if (!e?.id) return null;
  if (e["@removed"] || e.isCancelled) return { remoteId: e.id, deleted: true };
  if (!e.start) return null;
  let start: number, end: number;
  const allDay = !!e.isAllDay;
  if (allDay) {
    const sk = graphAllDayKey(e.start);
    if (!sk) return null;
    [start, end] = allDaySpan(sk, graphAllDayKey(e.end) || undefined);
  } else {
    start = parseGraphDateTime(e.start);
    end = e.end ? parseGraphDateTime(e.end) : start;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const body = e.body?.content != null
    ? (e.body.contentType?.toLowerCase() === "html" ? htmlToText(e.body.content) : e.body.content.trim())
    : (e.bodyPreview ?? "").trim();
  return {
    remoteId: e.id,
    deleted: false,
    etag: e["@odata.etag"] ?? null,
    fields: {
      title: e.subject ?? "",
      description: body,
      location: e.location?.displayName ?? "",
      start_at: start,
      end_at: Math.max(end, start),
      all_day: allDay,
    },
  };
}

/** "2026-12-18T15:00:00" (UTC wall time, no zone suffix: Graph takes the zone separately). */
const graphUtc = (ms: number) => new Date(ms).toISOString().slice(0, 19);

function graphTimes(f: EventFields, tz: string) {
  if (f.all_day) {
    const startKey = localDateKey(f.start_at);
    let endKey = localDateKey(f.end_at);
    if (endKey <= startKey) endKey = localDateKey(nextLocalMidnight(startKey));
    return {
      isAllDay: true,
      start: { dateTime: `${startKey}T00:00:00`, timeZone: tz },
      end: { dateTime: `${endKey}T00:00:00`, timeZone: tz },
    };
  }
  return {
    isAllDay: false,
    start: { dateTime: graphUtc(f.start_at), timeZone: "UTC" },
    end: { dateTime: graphUtc(Math.max(f.end_at, f.start_at)), timeZone: "UTC" },
  };
}

/** `transactionId` makes the insert idempotent: Graph answers a retry with the event it already made. */
export function graphInsertBody(f: EventFields, tz: string = localTimeZone(), transactionId?: string): Record<string, unknown> {
  return {
    ...(transactionId ? { transactionId } : {}),
    subject: f.title,
    body: { contentType: "text", content: f.description },
    location: { displayName: f.location },
    ...graphTimes(f, tz),
  };
}

export function graphPatchBody(remote: GraphEventJson, f: EventFields, tz: string = localTimeZone()): Record<string, unknown> | null {
  const cur = graphToChange(remote);
  const old = cur && !cur.deleted ? cur.fields : null;
  const body: Record<string, unknown> = {};
  if (!old || old.title !== f.title) body.subject = f.title;
  if (!old || !sameText(old.description, f.description)) body.body = { contentType: "text", content: f.description };
  if (!old || old.location !== f.location) body.location = { displayName: f.location };
  if (!old || !sameTimes(old, f)) Object.assign(body, graphTimes(f, tz));
  return Object.keys(body).length ? body : null;
}

const GRAPH_COLORS: Record<string, ColorName> = {
  auto: "blue", lightBlue: "blue", lightGreen: "green", lightOrange: "orange", lightGray: "gray",
  lightYellow: "yellow", lightTeal: "teal", lightPink: "pink", lightBrown: "orange", lightRed: "red",
};

export function graphCalendarToRemote(c: GraphCalendarJson): RemoteCalendar | null {
  if (!c?.id) return null;
  const color = c.hexColor ? nearestPaletteColor(c.hexColor) : (GRAPH_COLORS[c.color ?? "auto"] ?? "blue");
  return {
    remoteId: c.id,
    name: c.name || "Calendar",
    color,
    isPrimary: !!c.isDefaultCalendar,
    canWrite: c.canEdit !== false,
    visible: true,
  };
}

// ---- shared -----------------------------------------------------------------------------------------------

function sameTimes(a: EventFields, b: EventFields): boolean {
  if (a.all_day !== b.all_day) return false;
  if (a.all_day) return localDateKey(a.start_at) === localDateKey(b.start_at) && localDateKey(a.end_at) === localDateKey(b.end_at);
  // Providers store whole seconds.
  return Math.floor(a.start_at / 1000) === Math.floor(b.start_at / 1000) && Math.floor(a.end_at / 1000) === Math.floor(b.end_at / 1000);
}

/**
 * Whether two copies agree on every field Noir syncs. Used for conflict detection: providers bump the
 * etag for things Noir doesn't sync (RSVPs, reminders, attendees), which must not discard local edits.
 */
export function sameSyncedFields(a: EventFields, b: EventFields): boolean {
  return a.title === b.title && sameText(a.description, b.description) && a.location === b.location && sameTimes(a, b);
}

const B32HEX_ID = /^[0-9a-v]{5,1000}$/;

/**
 * Client-chosen id for creating the remote copy of a Noir event, so a retried create can't make a
 * duplicate. Google uses it as the event id (base32hex: a-v, 0-9, 5–1024 chars); Graph as the
 * `transactionId`. A UUID without dashes is valid as is.
 *
 * `prevRemoteId` is the remote id the event had before (undo of a delete that reached the provider):
 * the deleted id can't be reused, so each re-create gets the next `r<n>` suffix, still deterministic
 * so its own retries stay idempotent.
 */
export function remoteCreateId(noirId: string, prevRemoteId?: string | null): string {
  const compact = noirId.toLowerCase().replace(/-/g, "");
  const base = B32HEX_ID.test(compact) && compact.length <= 990
    ? compact
    : [...new TextEncoder().encode(noirId)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 990).padEnd(5, "0");
  if (!prevRemoteId) return base;
  const m = prevRemoteId.startsWith(base) ? /^r(\d+)$/.exec(prevRemoteId.slice(base.length)) : null;
  return `${base}r${m ? Number(m[1]) + 1 : 1}`;
}

export function changeToFields(c: RemoteChange): EventFields | null {
  return c.deleted ? null : c.fields;
}

// ---- colors -------------------------------------------------------------------------------------------------

function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return [hue, s, l];
}

/** Map any provider color to the closest Noir palette name by hue (low saturation → gray). */
export function nearestPaletteColor(hex: string | null | undefined): ColorName {
  const hsl = hex ? hexToHsl(hex) : null;
  if (!hsl) return "blue";
  const [h, s, l] = hsl;
  if (s < 0.18 || l < 0.12 || l > 0.94) return "gray";
  let best: ColorName = "gray", bestD = Infinity;
  for (const [name, value] of Object.entries(PALETTE) as [ColorName, string][]) {
    if (name === "gray") continue;
    const p = hexToHsl(value);
    if (!p) continue;
    const dh = Math.min(Math.abs(p[0] - h), 360 - Math.abs(p[0] - h));
    if (dh < bestD) { bestD = dh; best = name; }
  }
  return best;
}

// ---- sync tokens + retry --------------------------------------------------------------------------------

/** What `calendars.sync_token` holds: the provider token plus when its window was opened. */
export interface StoredToken { t: string; from: number; to: number; at: number }

export function encodeToken(t: StoredToken): string { return JSON.stringify(t); }

export function decodeToken(raw: string | null | undefined): StoredToken | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StoredToken>;
    if (typeof v?.t === "string" && v.t) return { t: v.t, from: Number(v.from) || 0, to: Number(v.to) || 0, at: Number(v.at) || 0 };
  } catch { /* legacy raw token */ }
  return { t: raw, from: 0, to: 0, at: 0 };
}

/** Exponential backoff for queued pushes: 15 s, 30 s, 1 m … capped at 30 min. */
export function backoffMs(attempts: number): number {
  return Math.min(30 * 60_000, 15_000 * 2 ** Math.max(0, Math.min(attempts, 12)));
}
