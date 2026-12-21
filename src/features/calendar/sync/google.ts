/** Google Calendar API v3 adapter. Incremental sync via `syncToken`; recurring events are expanded. */
import { SyncError, calApi, httpError, parseJson } from "./api";
import {
  googleCalendarToRemote, googleInsertBody, googlePatchBody, googleToChange,
  type GoogleCalendarJson, type GoogleEventJson, type RemoteCalendar, type RemoteChange,
} from "./mapping";
import type { ProviderAdapter, PullResult } from "./provider";

const BASE = "https://www.googleapis.com/calendar/v3";
const enc = encodeURIComponent;
const eventsUrl = (cal: string) => `${BASE}/calendars/${enc(cal)}/events`;
const eventUrl = (cal: string, id: string) => `${eventsUrl(cal)}/${enc(id)}`;

interface EventsPage { items?: GoogleEventJson[]; nextPageToken?: string; nextSyncToken?: string }

async function fetchRaw(acc: string, cal: string, id: string): Promise<GoogleEventJson | null> {
  const r = await calApi(acc, "GET", eventUrl(cal, id));
  if (r.status === 404 || r.status === 410) return null;
  if (r.status !== 200) throw httpError(r, "Reading the event");
  return parseJson<GoogleEventJson>(r);
}

async function listPages(acc: string, cal: string, base: Record<string, string>): Promise<{ changes: RemoteChange[]; token: string }> {
  const changes: RemoteChange[] = [];
  let pageToken: string | undefined;
  let token = "";
  for (let guard = 0; guard < 400; guard++) {
    const q = new URLSearchParams({ singleEvents: "true", maxResults: "250", ...base });
    if (pageToken) q.set("pageToken", pageToken);
    const r = await calApi(acc, "GET", `${eventsUrl(cal)}?${q}`);
    if (r.status !== 200) throw httpError(r, "Fetching events");
    const page = parseJson<EventsPage>(r);
    for (const item of page.items ?? []) {
      const c = googleToChange(item);
      if (c) changes.push(c);
    }
    pageToken = page.nextPageToken;
    if (!pageToken) { token = page.nextSyncToken ?? ""; break; }
  }
  // Truncated: a partial list would make a full pull delete every mirror it didn't reach.
  if (pageToken) throw new SyncError("io", "Too many events to fetch.");
  return { changes, token };
}

export const google: ProviderAdapter = {
  provider: "google",
  label: "Google Calendar",

  async listCalendars(acc) {
    const out: RemoteCalendar[] = [];
    let pageToken: string | undefined;
    for (let guard = 0; guard < 20; guard++) {
      const q = new URLSearchParams({ maxResults: "250", minAccessRole: "reader" });
      if (pageToken) q.set("pageToken", pageToken);
      const r = await calApi(acc, "GET", `${BASE}/users/me/calendarList?${q}`);
      if (r.status !== 200) throw httpError(r, "Listing calendars");
      const page = parseJson<{ items?: GoogleCalendarJson[]; nextPageToken?: string }>(r);
      for (const item of page.items ?? []) {
        const c = googleCalendarToRemote(item);
        if (c) out.push(c);
      }
      pageToken = page.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  },

  async pullChanges(acc, cal, token, window): Promise<PullResult> {
    if (token?.t) {
      try {
        const res = await listPages(acc, cal, { syncToken: token.t });
        return { ...res, full: false, window: { from: token.from, to: token.to } };
      } catch (e) {
        // 410 Gone: the sync token expired; start over with a full pull.
        if (!(e instanceof SyncError && e.status === 410)) throw e;
      }
    }
    const res = await listPages(acc, cal, {
      timeMin: new Date(window.from).toISOString(),
      timeMax: new Date(window.to).toISOString(),
    });
    return { ...res, full: true, window };
  },

  async getEvent(acc, cal, id) {
    const raw = await fetchRaw(acc, cal, id);
    return raw ? googleToChange(raw) : null;
  },

  async createEvent(acc, cal, fields, createId) {
    const r = await calApi(acc, "POST", eventsUrl(cal), googleInsertBody(fields, undefined, createId));
    let j: GoogleEventJson;
    if (r.status === 409) {
      // Already created by an earlier attempt whose answer was lost: adopt it.
      const existing = await fetchRaw(acc, cal, createId);
      if (!existing || existing.status === "cancelled") throw httpError(r, "Creating the event");
      j = existing;
    } else if (r.status === 200 || r.status === 201) {
      j = parseJson<GoogleEventJson>(r);
    } else throw httpError(r, "Creating the event");
    return { remoteId: j.id, etag: j.etag ?? null, change: googleToChange(j) };
  },

  async updateEvent(acc, cal, id, fields, etag) {
    const raw = await fetchRaw(acc, cal, id);
    if (!raw || raw.status === "cancelled") throw new SyncError("gone", "The event was deleted in Google Calendar.", 410);
    if (etag && raw.etag && raw.etag !== etag) throw new SyncError("conflict", "The event changed in Google Calendar.", 412);
    const body = googlePatchBody(raw, fields);
    if (!body) return { remoteId: id, etag: raw.etag ?? null, change: googleToChange(raw) };
    const r = await calApi(acc, "PATCH", eventUrl(cal, id), body, raw.etag ? { "If-Match": raw.etag } : undefined);
    if (r.status !== 200) throw httpError(r, "Saving the event");
    const j = parseJson<GoogleEventJson>(r);
    return { remoteId: id, etag: j.etag ?? null, change: googleToChange(j) };
  },

  async deleteEvent(acc, cal, id, etag) {
    const r = await calApi(acc, "DELETE", eventUrl(cal, id), undefined, etag ? { "If-Match": etag } : undefined);
    if (r.status === 200 || r.status === 204 || r.status === 404 || r.status === 410) return;
    throw httpError(r, "Deleting the event");
  },
};
