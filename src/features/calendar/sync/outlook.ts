/**
 * Microsoft Graph v1.0 adapter (Outlook.com and work/school accounts). Incremental sync is a
 * `calendarView/delta` per calendar; the deltaLink is the token. Times are requested in UTC.
 */
import { SyncError, calApi, httpError, parseJson } from "./api";
import {
  graphCalendarToRemote, graphInsertBody, graphPatchBody, graphToChange,
  type GraphCalendarJson, type GraphEventJson, type RemoteCalendar, type RemoteChange,
} from "./mapping";
import type { ProviderAdapter, PullResult, SyncWindow } from "./provider";

const GRAPH = "https://graph.microsoft.com/v1.0";
const TZ = { Prefer: 'outlook.timezone="UTC"' };
const enc = encodeURIComponent;
const eventUrl = (id: string) => `${GRAPH}/me/events/${enc(id)}`;

interface DeltaPage { value?: GraphEventJson[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string }

/** Delta state that Graph no longer knows (expired/reset): start over. */
const isResync = (status: number, body: string) =>
  status === 410 || ((status === 400 || status === 404) && /syncState|resync|DeltaToken|InvalidSyncToken/i.test(body));

async function fetchRaw(acc: string, id: string): Promise<GraphEventJson | null> {
  const r = await calApi(acc, "GET", eventUrl(id), undefined, TZ);
  if (r.status === 404 || r.status === 410) return null;
  if (r.status !== 200) throw httpError(r, "Reading the event");
  return parseJson<GraphEventJson>(r);
}

class ResyncNeeded extends Error {}

async function walkDelta(acc: string, firstUrl: string, incremental: boolean): Promise<{ changes: RemoteChange[]; token: string }> {
  const changes: RemoteChange[] = [];
  let url: string | undefined = firstUrl;
  for (let guard = 0; url && guard < 500; guard++) {
    const r = await calApi(acc, "GET", url, undefined, { Prefer: `odata.maxpagesize=200, ${TZ.Prefer}` });
    if (incremental && isResync(r.status, r.body)) throw new ResyncNeeded();
    if (r.status !== 200) throw httpError(r, "Fetching events");
    const page = parseJson<DeltaPage>(r);
    for (const item of page.value ?? []) {
      const c = graphToChange(item);
      if (c) changes.push(c);
    }
    if (page["@odata.deltaLink"]) return { changes, token: page["@odata.deltaLink"] };
    url = page["@odata.nextLink"];
  }
  return { changes, token: "" };
}

const windowUrl = (cal: string, w: SyncWindow) => {
  const q = new URLSearchParams({ startDateTime: new Date(w.from).toISOString(), endDateTime: new Date(w.to).toISOString() });
  return `${GRAPH}/me/calendars/${enc(cal)}/calendarView/delta?${q}`;
};

export const outlook: ProviderAdapter = {
  provider: "outlook",
  label: "Outlook",

  async listCalendars(acc) {
    const out: RemoteCalendar[] = [];
    let url: string | undefined = `${GRAPH}/me/calendars?$top=100&$select=id,name,color,hexColor,isDefaultCalendar,canEdit`;
    for (let guard = 0; url && guard < 20; guard++) {
      const r = await calApi(acc, "GET", url);
      if (r.status !== 200) throw httpError(r, "Listing calendars");
      const page = parseJson<{ value?: GraphCalendarJson[]; "@odata.nextLink"?: string }>(r);
      for (const item of page.value ?? []) {
        const c = graphCalendarToRemote(item);
        if (c) out.push(c);
      }
      url = page["@odata.nextLink"];
    }
    return out;
  },

  async pullChanges(acc, cal, token, window): Promise<PullResult> {
    if (token?.t) {
      try {
        const res = await walkDelta(acc, token.t, true);
        return { ...res, full: false, window: { from: token.from, to: token.to } };
      } catch (e) {
        if (!(e instanceof ResyncNeeded)) throw e;
      }
    }
    const res = await walkDelta(acc, windowUrl(cal, window), false);
    return { ...res, full: true, window };
  },

  async getEvent(acc, _cal, id) {
    const raw = await fetchRaw(acc, id);
    return raw ? graphToChange(raw) : null;
  },

  async createEvent(acc, cal, fields, createId) {
    const r = await calApi(acc, "POST", `${GRAPH}/me/calendars/${enc(cal)}/events`, graphInsertBody(fields, undefined, createId), TZ);
    if (r.status !== 201 && r.status !== 200) throw httpError(r, "Creating the event");
    const j = parseJson<GraphEventJson>(r);
    return { remoteId: j.id, etag: j["@odata.etag"] ?? null, change: graphToChange(j) };
  },

  async updateEvent(acc, _cal, id, fields, etag) {
    const raw = await fetchRaw(acc, id);
    if (!raw || raw.isCancelled) throw new SyncError("gone", "The event was deleted in Outlook.", 404);
    const remoteTag = raw["@odata.etag"] ?? null;
    if (etag && remoteTag && remoteTag !== etag) throw new SyncError("conflict", "The event changed in Outlook.", 412);
    const body = graphPatchBody(raw, fields);
    if (!body) return { remoteId: id, etag: remoteTag, change: graphToChange(raw) };
    const r = await calApi(acc, "PATCH", eventUrl(id), body, { ...TZ, ...(remoteTag ? { "If-Match": remoteTag } : {}) });
    if (r.status !== 200) throw httpError(r, "Saving the event");
    const j = parseJson<GraphEventJson>(r);
    return { remoteId: id, etag: j["@odata.etag"] ?? null, change: graphToChange(j) };
  },

  async deleteEvent(acc, _cal, id, etag) {
    const r = await calApi(acc, "DELETE", eventUrl(id), undefined, etag ? { "If-Match": etag } : undefined);
    if (r.status === 200 || r.status === 204 || r.status === 404 || r.status === 410) return;
    throw httpError(r, "Deleting the event");
  },
};
