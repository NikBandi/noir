// Unit tests for the calendar sync mapping (pure functions). Run: node --test tests/
// Node ≥ 22.18 strips the TypeScript types natively; nothing else is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backoffMs, decodeToken, encodeToken, googleCalendarToRemote, googleInsertBody, googlePatchBody, googleToChange,
  graphCalendarToRemote, graphInsertBody, graphPatchBody, graphToChange, htmlToText, localDateKey, localMidnight,
  nearestPaletteColor, parseGraphDateTime, remoteCreateId, sameSyncedFields, type EventFields, type GoogleEventJson, type GraphEventJson,
} from "../src/features/calendar/sync/mapping.ts";

const fieldsOf = (c: ReturnType<typeof googleToChange>) => {
  assert.ok(c && !c.deleted);
  return c.fields;
};

test("google timed event", () => {
  const f = fieldsOf(googleToChange({
    id: "abc", etag: "\"1\"", summary: "Standup", location: "Room 1", description: "Daily",
    start: { dateTime: "2026-12-18T09:00:00+01:00" }, end: { dateTime: "2026-12-18T09:15:00+01:00" },
  }));
  assert.equal(f.start_at, Date.UTC(2026, 11, 18, 8, 0));
  assert.equal(f.end_at, Date.UTC(2026, 11, 18, 8, 15));
  assert.equal(f.all_day, false);
  assert.equal(f.title, "Standup");
  assert.equal(f.location, "Room 1");
});

test("google all-day event spans local midnights (end exclusive)", () => {
  const c = googleToChange({ id: "x", start: { date: "2026-12-24" }, end: { date: "2026-12-26" } });
  const f = fieldsOf(c);
  assert.equal(f.all_day, true);
  assert.equal(f.start_at, new Date(2026, 11, 24).getTime());
  assert.equal(f.end_at, new Date(2026, 11, 26).getTime());
});

test("google all-day with missing/invalid end still covers one day", () => {
  const f = fieldsOf(googleToChange({ id: "x", start: { date: "2026-03-01" } }));
  assert.equal(f.end_at, new Date(2026, 2, 2).getTime());
});

test("google cancelled → deleted; no times → skipped", () => {
  assert.deepEqual(googleToChange({ id: "gone", status: "cancelled" }), { remoteId: "gone", deleted: true });
  assert.equal(googleToChange({ id: "weird" }), null);
});

test("google insert body (timed + all-day)", () => {
  const timed: EventFields = { title: "A", description: "", location: "", start_at: Date.UTC(2026, 0, 5, 10), end_at: Date.UTC(2026, 0, 5, 11), all_day: false };
  const b = googleInsertBody(timed, "Europe/Berlin") as { start: Record<string, unknown>; end: Record<string, unknown> };
  assert.deepEqual(b.start, { dateTime: "2026-01-05T10:00:00.000Z", timeZone: "Europe/Berlin" });
  assert.equal("date" in b.start, false);

  const allDay: EventFields = { ...timed, all_day: true, start_at: new Date(2026, 0, 5).getTime(), end_at: new Date(2026, 0, 6).getTime() };
  const a = googleInsertBody(allDay) as { start: unknown; end: unknown };
  assert.deepEqual(a.start, { date: "2026-01-05" });
  assert.deepEqual(a.end, { date: "2026-01-06" });
});

test("google patch sends only changed fields, nulls the other time kind", () => {
  const remote: GoogleEventJson = {
    id: "e", etag: "\"7\"", summary: "Lunch", description: "<b>Bring</b> cash<br>Thanks", location: "Cafe",
    start: { dateTime: "2026-02-01T12:00:00Z" }, end: { dateTime: "2026-02-01T13:00:00Z" },
  };
  const local = fieldsOf(googleToChange(remote));
  assert.equal(local.description, "Bring cash\nThanks");
  assert.equal(googlePatchBody(remote, local), null, "unchanged → no patch (HTML description kept)");

  assert.deepEqual(googlePatchBody(remote, { ...local, title: "Late lunch" }), { summary: "Late lunch" });

  const toAllDay = googlePatchBody(remote, { ...local, all_day: true, start_at: new Date(2026, 1, 1).getTime(), end_at: new Date(2026, 1, 2).getTime() }) as Record<string, Record<string, unknown>>;
  assert.deepEqual(toAllDay.start, { date: "2026-02-01", dateTime: null, timeZone: null });
});

test("graph timed event in UTC with 7-digit fractions", () => {
  const f = fieldsOf(graphToChange({
    id: "AAMk", "@odata.etag": "W/\"abc\"", subject: "Review",
    body: { contentType: "html", content: "<html><head><style>p{}</style></head><body><p>Agenda&nbsp;&amp; notes</p></body></html>" },
    location: { displayName: "Teams" },
    start: { dateTime: "2026-12-18T15:30:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-18T16:00:00.0000000", timeZone: "UTC" },
  }));
  assert.equal(f.start_at, Date.UTC(2026, 11, 18, 15, 30));
  assert.equal(f.end_at, Date.UTC(2026, 11, 18, 16));
  assert.equal(f.description, "Agenda & notes");
  assert.equal(f.location, "Teams");
});

test("graph all-day dates survive a zone shift", () => {
  // An all-day event created in UTC+1 and reported in UTC starts at 23:00 the previous day.
  const f = fieldsOf(graphToChange({
    id: "x", isAllDay: true,
    start: { dateTime: "2026-12-24T00:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-25T00:00:00.0000000", timeZone: "UTC" },
  }));
  assert.equal(f.start_at, new Date(2026, 11, 24).getTime());
  assert.equal(f.end_at, new Date(2026, 11, 25).getTime());
  const shifted = fieldsOf(graphToChange({
    id: "y", isAllDay: true,
    start: { dateTime: "2026-12-23T23:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-24T23:00:00.0000000", timeZone: "UTC" },
  }));
  assert.equal(localDateKey(shifted.start_at), "2026-12-24");
  assert.equal(localDateKey(shifted.end_at), "2026-12-25");
});

test("graph removed / cancelled → deleted", () => {
  assert.deepEqual(graphToChange({ id: "r", "@removed": { reason: "deleted" } }), { remoteId: "r", deleted: true });
  assert.deepEqual(graphToChange({ id: "c", isCancelled: true }), { remoteId: "c", deleted: true });
});

test("graph insert + patch", () => {
  const f: EventFields = { title: "T", description: "d", location: "L", start_at: Date.UTC(2026, 4, 1, 9), end_at: Date.UTC(2026, 4, 1, 10), all_day: false };
  const ins = graphInsertBody(f) as Record<string, unknown>;
  assert.deepEqual(ins.start, { dateTime: "2026-05-01T09:00:00", timeZone: "UTC" });
  assert.deepEqual(ins.body, { contentType: "text", content: "d" });
  assert.equal(ins.isAllDay, false);

  const remote: GraphEventJson = {
    id: "1", subject: "T", body: { contentType: "text", content: "d" }, location: { displayName: "L" },
    start: { dateTime: "2026-05-01T09:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2026-05-01T10:00:00.0000000", timeZone: "UTC" },
  };
  assert.equal(graphPatchBody(remote, f), null);
  const moved = graphPatchBody(remote, { ...f, start_at: f.start_at + 3_600_000, end_at: f.end_at + 3_600_000 }) as Record<string, unknown>;
  assert.deepEqual(Object.keys(moved).sort(), ["end", "isAllDay", "start"]);
  assert.deepEqual(moved.start, { dateTime: "2026-05-01T10:00:00", timeZone: "UTC" });

  const allDay = graphInsertBody({ ...f, all_day: true, start_at: new Date(2026, 4, 1).getTime(), end_at: new Date(2026, 4, 2).getTime() }, "Asia/Kolkata") as Record<string, unknown>;
  assert.deepEqual(allDay.start, { dateTime: "2026-05-01T00:00:00", timeZone: "Asia/Kolkata" });
  assert.deepEqual(allDay.end, { dateTime: "2026-05-02T00:00:00", timeZone: "Asia/Kolkata" });
});

test("parseGraphDateTime handles offsets and junk", () => {
  assert.equal(parseGraphDateTime({ dateTime: "2026-01-01T00:00:00Z" }), Date.UTC(2026, 0, 1));
  assert.equal(parseGraphDateTime({ dateTime: "2026-01-01T01:00:00+01:00" }), Date.UTC(2026, 0, 1));
  assert.ok(Number.isNaN(parseGraphDateTime({ dateTime: "nope" })));
  assert.ok(Number.isNaN(parseGraphDateTime(undefined)));
});

test("calendar lists", () => {
  assert.deepEqual(googleCalendarToRemote({ id: "me@x.com", summary: "Me", primary: true, accessRole: "owner", backgroundColor: "#9fc6e7", selected: true }),
    { remoteId: "me@x.com", name: "Me", color: "blue", isPrimary: true, canWrite: true, visible: true });
  const holidays = googleCalendarToRemote({ id: "en.usa#holiday@group.v.calendar.google.com", summary: "Holidays", accessRole: "reader", backgroundColor: "#16a765" });
  assert.equal(holidays?.canWrite, false);
  assert.equal(holidays?.color, "green");
  assert.equal(googleCalendarToRemote({ id: "fb", accessRole: "freeBusyReader" }), null);
  assert.equal(googleCalendarToRemote({ id: "d", deleted: true }), null);

  const g = graphCalendarToRemote({ id: "AQ", name: "Calendar", color: "lightRed", hexColor: "", isDefaultCalendar: true, canEdit: true });
  assert.deepEqual(g, { remoteId: "AQ", name: "Calendar", color: "red", isPrimary: true, canWrite: true, visible: true });
  assert.equal(graphCalendarToRemote({ id: "B", canEdit: false, hexColor: "#e5484d" })?.canWrite, false);
});

test("nearest palette color", () => {
  assert.equal(nearestPaletteColor("#d50000"), "red");
  assert.equal(nearestPaletteColor("#f4511e"), "orange");
  assert.equal(nearestPaletteColor("#8e24aa"), "purple");
  assert.equal(nearestPaletteColor("#616161"), "gray");
  assert.equal(nearestPaletteColor("not a color"), "blue");
});

test("htmlToText", () => {
  assert.equal(htmlToText("plain &amp; simple"), "plain &amp; simple", "plain text is left alone");
  assert.equal(htmlToText("<ul><li>one</li><li>two</li></ul>"), "• one\n• two");
  assert.equal(htmlToText("a<br/>b&#39;s &lt;c&gt;"), "a\nb's <c>");
  assert.equal(htmlToText(undefined), "");
});

test("tokens + backoff", () => {
  const t = { t: "CPDAlv", from: 1, to: 2, at: 3 };
  assert.deepEqual(decodeToken(encodeToken(t)), t);
  assert.deepEqual(decodeToken("raw-token"), { t: "raw-token", from: 0, to: 0, at: 0 });
  assert.equal(decodeToken(null), null);
  assert.equal(backoffMs(0), 15_000);
  assert.equal(backoffMs(2), 60_000);
  assert.equal(backoffMs(50), 30 * 60_000);
});

test("local date helpers", () => {
  assert.equal(localDateKey(localMidnight("2026-07-04")), "2026-07-04");
  assert.ok(Number.isNaN(localMidnight("2026-7-4")));
});

test("graph all-day at UTC+13/+14 keeps its floating date", () => {
  const f = fieldsOf(graphToChange({
    id: "k", isAllDay: true,
    start: { dateTime: "2026-12-24T00:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-25T00:00:00.0000000", timeZone: "UTC" },
  }));
  assert.equal(localDateKey(f.start_at), "2026-12-24");
  assert.equal(localDateKey(f.end_at), "2026-12-25");
});

test("idempotent create ids", () => {
  const id = "3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f";
  const g = remoteCreateId(id);
  assert.equal(g, "3f2a9c1e7b4d4e8a9c0f1a2b3c4d5e6f");
  assert.match(g, /^[0-9a-v]{5,1024}$/);
  assert.equal(remoteCreateId(id), g, "deterministic");
  assert.equal(remoteCreateId(id, g), `${g}r1`);
  assert.equal(remoteCreateId(id, `${g}r1`), `${g}r2`);
  assert.equal(remoteCreateId(id, "googleOwnId"), `${g}r1`);
  assert.match(remoteCreateId("Weird_ID!"), /^[0-9a-v]{5,}$/);
  const f: EventFields = { title: "T", description: "", location: "", start_at: Date.UTC(2026, 0, 1, 9), end_at: Date.UTC(2026, 0, 1, 10), all_day: false };
  assert.equal((googleInsertBody(f, "UTC", g) as Record<string, unknown>).id, g);
  assert.equal((graphInsertBody(f, "UTC", g) as Record<string, unknown>).transactionId, g);
  assert.equal("id" in googleInsertBody(f, "UTC"), false);
});

test("sameSyncedFields ignores unsynced differences only", () => {
  const f: EventFields = { title: "T", description: "d ", location: "L", start_at: 1_000_000, end_at: 2_000_000, all_day: false };
  assert.ok(sameSyncedFields(f, { ...f, description: "d", start_at: 1_000_400 }));
  assert.ok(!sameSyncedFields(f, { ...f, title: "U" }));
  assert.ok(!sameSyncedFields(f, { ...f, end_at: 3_000_000 }));
});
