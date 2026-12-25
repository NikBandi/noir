// Unit tests for the export formatters (pure functions). Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { docToMarkdown, notesToMarkdown, safeFileName } from "../src/features/settings/export/markdown.ts";
import { csvField, tasksToCsv } from "../src/features/settings/export/csv.ts";
import { eventsToIcs, foldLine, icsText } from "../src/features/settings/export/ics.ts";
import { EXPORT_FORMAT_VERSION, toJson } from "../src/features/settings/export/json.ts";

const t = (text: string, marks?: { type: string; attrs?: Record<string, unknown> }[]) => ({ type: "text", text, ...(marks ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });

// ---- markdown ----

test("headings, paragraphs and inline marks", () => {
  const md = docToMarkdown(doc(
    { type: "heading", attrs: { level: 2 }, content: [t("Title")] },
    p(t("a "), t("bold", [{ type: "bold" }]), t(" "), t("it", [{ type: "italic" }]), t(" "), t("gone", [{ type: "strike" }]), t(" "), t("x()", [{ type: "code" }])),
    p(t("site", [{ type: "link", attrs: { href: "https://e.com" } }])),
  ));
  assert.equal(md, "## Title\n\na **bold** *it* ~~gone~~ `x()`\n\n[site](https://e.com)\n");
});

test("lists, task lists, nesting", () => {
  const md = docToMarkdown(doc(
    { type: "bulletList", content: [
      { type: "listItem", content: [p(t("one")), { type: "bulletList", content: [{ type: "listItem", content: [p(t("inner"))] }] }] },
      { type: "listItem", content: [p(t("two"))] },
    ] },
    { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(t("c"))] }, { type: "listItem", content: [p(t("d"))] }] },
    { type: "taskList", content: [
      { type: "taskItem", attrs: { checked: true }, content: [p(t("done"))] },
      { type: "taskItem", attrs: { checked: false }, content: [p(t("open"))] },
    ] },
  ));
  assert.equal(md, "- one\n  - inner\n- two\n\n3. c\n4. d\n\n- [x] done\n- [ ] open\n");
});

test("code block, blockquote, callout, rule, hard break", () => {
  const md = docToMarkdown(doc(
    { type: "codeBlock", attrs: { language: "ts" }, content: [t("let a = 1;\nlet b = 2;")] },
    { type: "blockquote", content: [p(t("quoted"))] },
    { type: "callout", attrs: { kind: "warning" }, content: [p(t("careful"))] },
    { type: "horizontalRule" },
    p(t("a"), { type: "hardBreak" }, t("b")),
  ));
  assert.equal(md, "```ts\nlet a = 1;\nlet b = 2;\n```\n\n> quoted\n\n> [!WARNING]\n> careful\n\n---\n\na  \nb\n");
});

test("tables become pipe tables with escaped pipes", () => {
  const cell = (type: string, s: string) => ({ type, content: [p(t(s))] });
  const md = docToMarkdown(doc({ type: "table", content: [
    { type: "tableRow", content: [cell("tableHeader", "A"), cell("tableHeader", "B")] },
    { type: "tableRow", content: [cell("tableCell", "1|2"), cell("tableCell", "3")] },
  ] }));
  assert.equal(md, "| A | B |\n| --- | --- |\n| 1\\|2 | 3 |\n");
});

test("notes with images, videos, and embeds export cleanly to markdown", () => {
  const md = docToMarkdown(doc(
    { type: "noteImage", attrs: { src: "C:/data/note-media/a b.png", alt: "Diagram" } },
    { type: "noteVideo", attrs: { src: "https://example.com/clip.mp4", title: "Demo clip" } },
    { type: "noteEmbed", attrs: { url: "https://youtu.be/abc", title: "YouTube" } },
  ));
  assert.equal(md, "![Diagram](<C:/data/note-media/a b.png>)\n\n[Demo clip](https://example.com/clip.mp4)\n\n[YouTube](https://youtu.be/abc)\n");
});

test("unknown nodes fall back to their text", () => {
  const md = docToMarkdown(doc({ type: "details", content: [{ type: "detailsSummary", content: [t("Sum")] }, { type: "detailsContent", content: [p(t("Body"))] }] }));
  assert.match(md, /Sum/);
  assert.match(md, /Body/);
});

test("markdown special characters in text are escaped", () => {
  assert.equal(docToMarkdown(doc(p(t("*not bold* [x]")))), "\\*not bold\\* \\[x\\]\n");
});

test("safe file names", () => {
  assert.equal(safeFileName('  a\\b/c:d*e?f"g<h>i|j  '), "abcdefghij");
  assert.equal(safeFileName("..."), "Untitled");
  assert.equal(safeFileName(""), "Untitled");
  assert.equal(safeFileName("CON"), "CON_");
  assert.ok(safeFileName("x".repeat(300)).length <= 100);
  assert.equal(safeFileName("a\u007fb\u0085c\u009fd"), "abcd");
});

test("list items keep separate paragraphs; nested lists stay tight", () => {
  const md = docToMarkdown(doc({ type: "bulletList", content: [
    { type: "listItem", content: [p(t("one")), p(t("two")), { type: "bulletList", content: [{ type: "listItem", content: [p(t("in"))] }] }] },
  ] }));
  assert.equal(md, "- one\n\n  two\n  - in\n");
});

test("code spans and fences outgrow backticks inside", () => {
  assert.equal(docToMarkdown(doc(p(t("a ``b`` c", [{ type: "code" }])))), "```a ``b`` c```\n");
  assert.equal(docToMarkdown(doc(p(t("`x", [{ type: "code" }])))), "`` `x ``\n");
  const md = docToMarkdown(doc({ type: "codeBlock", content: [t("````\nhi")] }));
  assert.equal(md, "`````\n````\nhi\n`````\n");
});

test("link targets with spaces or parentheses go in angle brackets", () => {
  const link = (href: string) => docToMarkdown(doc(p(t("x", [{ type: "link", attrs: { href } }]))));
  assert.equal(link("https://e.com/a_(b)"), "[x](<https://e.com/a_(b)>)\n");
  assert.equal(link("file:///C:/My Docs/a.md"), "[x](<file:///C:/My Docs/a.md>)\n");
  assert.equal(link("https://e.com/<x>"), "[x](<https://e.com/%3Cx%3E>)\n");
  assert.equal(link("https://e.com/ok"), "[x](https://e.com/ok)\n");
});

test("notesToMarkdown lays files out by folder, de-duplicates and writes front matter", () => {
  const folders = [
    { id: "f1", name: "School", parent_id: null },
    { id: "f2", name: "Math/Calc", parent_id: "f1" },
  ];
  const base = { pinned: false, created_at: Date.UTC(2026, 0, 2, 3, 4, 5), updated_at: Date.UTC(2026, 0, 3) };
  const files = notesToMarkdown([
    { ...base, id: "n1", title: "Notes", folder_id: "f2", content: JSON.stringify(doc(p(t("hi")))) },
    { ...base, id: "n2", title: "Notes", folder_id: "f2", content: "", pinned: true },
    { ...base, id: "n3", title: "", folder_id: "gone", content: "not json" },
  ], folders);
  assert.deepEqual(files.map((f) => f.path), ["School/MathCalc/Notes.md", "School/MathCalc/Notes (2).md", "Untitled.md"]);
  assert.equal(files[0].contents, "---\ntitle: \"Notes\"\ncreated: 2026-01-02T03:04:05.000Z\nupdated: 2026-01-03T00:00:00.000Z\npinned: false\n---\n\nhi\n");
  assert.match(files[1].contents, /pinned: true/);
  assert.match(files[2].contents, /not json/);
});

// ---- csv ----

test("csv fields are quoted only when needed", () => {
  assert.equal(csvField("plain"), "plain");
  assert.equal(csvField("a,b"), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField("two\nlines"), '"two\nlines"');
  assert.equal(csvField(null), "");
});

test("csv fields that look like formulas open as text", () => {
  assert.equal(csvField("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(csvField("+1"), "'+1");
  assert.equal(csvField("-x"), "'-x");
  assert.equal(csvField("@cmd"), "'@cmd");
  assert.equal(csvField('=HYPERLINK("a","b")'), `"'=HYPERLINK(""a"",""b"")"`);
  assert.equal(csvField("a=b"), "a=b");
});

test("tasksToCsv has a BOM, a header and CRLF rows", () => {
  const csv = tasksToCsv(
    [
      { id: "a", title: "Café, essay", stage: "doing", priority: 1, subject_id: "s", tag_ids: ["t1", "t2"], due_date: "2026-03-01", done_at: null, notes: "line1\nline2", parent_id: null, repeat_id: "r" },
      { id: "b", title: "Sub", stage: "done", priority: 3, subject_id: null, tag_ids: [], due_date: null, done_at: Date.UTC(2026, 1, 1), notes: "", parent_id: "a", repeat_id: null },
    ],
    { subjects: [{ id: "s", name: "School" }], tags: [{ id: "t1", name: "x" }, { id: "t2", name: "y" }], repeats: [{ id: "r", label: "Every day" }] },
  );
  assert.ok(csv.startsWith("\uFEFF"));
  const rows = csv.slice(1).split("\r\n");
  assert.equal(rows[0], "title,status,priority,subject,tags,due date,done at,description,parent title,repeats");
  assert.equal(rows[1], '"Café, essay",In progress,High,School,x; y,2026-03-01,,"line1\nline2",,Every day');
  assert.equal(rows[2], "Sub,Done,Low,,,,2026-02-01T00:00:00.000Z,,\"Café, essay\",");
});

// ---- ics ----

test("ics text escaping", () => {
  assert.equal(icsText("a\\b;c,d\ne"), "a\\\\b\\;c\\,d\\ne");
});

test("lines fold at 75 octets without splitting a character", () => {
  const line = "DESCRIPTION:" + "é".repeat(60);
  const folded = foldLine(line);
  for (const part of folded.split("\r\n")) assert.ok(Buffer.byteLength(part, "utf8") <= 75);
  assert.equal(folded.split("\r\n").map((s, i) => (i ? s.slice(1) : s)).join(""), line);
});

test("eventsToIcs writes timed events in UTC and all-day events as dates", () => {
  const ics = eventsToIcs([
    { id: "e1", title: "Meet, sync", description: "", location: "Room 1", start_at: Date.UTC(2026, 4, 1, 14, 30), end_at: Date.UTC(2026, 4, 1, 15), all_day: false },
    { id: "e2", title: "Trip", description: "x", location: "", start_at: new Date(2026, 4, 2).getTime(), end_at: new Date(2026, 4, 4).getTime(), all_day: true },
  ], Date.UTC(2026, 11, 21, 8));
  assert.ok(ics.endsWith("\r\n"));
  assert.ok(!/[^\r]\n/.test(ics));
  const lines = ics.split("\r\n");
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.ok(lines.includes("VERSION:2.0"));
  assert.ok(lines.includes("UID:e1@noir"));
  assert.ok(lines.includes("DTSTAMP:20261221T080000Z"));
  assert.ok(lines.includes("DTSTART:20260501T143000Z"));
  assert.ok(lines.includes("DTEND:20260501T150000Z"));
  assert.ok(lines.includes("SUMMARY:Meet\\, sync"));
  assert.ok(lines.includes("LOCATION:Room 1"));
  assert.ok(lines.includes("DTSTART;VALUE=DATE:20260502"));
  assert.ok(lines.includes("DTEND;VALUE=DATE:20260504"));
  assert.equal(lines.filter((l) => l === "BEGIN:VEVENT").length, 2);
  assert.equal(lines.at(-2), "END:VCALENDAR");
});

// ---- json ----

test("toJson carries a format version and strips secrets from calendars", () => {
  const out = JSON.parse(toJson({
    notes: [], folders: [], todos: [], tags: [], subjects: [], repeats: [], events: [],
    calendars: [{ id: "c", name: "Work", sync_token: "secret", access_token: "x" } as unknown as Record<string, unknown>],
  }, Date.UTC(2026, 0, 1)));
  assert.equal(out.format, "noir-export");
  assert.equal(out.version, EXPORT_FORMAT_VERSION);
  assert.equal(out.exported_at, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(out.calendars, [{ id: "c", name: "Work" }]);
  assert.ok(Array.isArray(out.subtasks));
});

test("zip export links note media to the bundled note-media folder", () => {
  const img = "C:\\Users\\me\\AppData\\Roaming\\com.noir.app\\note-media\\0f8fad5b-d9cb-469f-a165-70867728950e.png";
  const content = JSON.stringify(doc({ type: "noteImage", attrs: { src: img, alt: "chart" } },
    { type: "noteImage", attrs: { src: "https://example.com/a.png", alt: "web" } }));
  const notes = [{ id: "n1", title: "Plan", content, folder_id: "f1", created_at: 0, updated_at: 0, pinned: 0 }];
  const folders = [{ id: "f1", name: "Work", parent_id: null }];
  const [bundled] = notesToMarkdown(notes, folders, { under: "notes" });
  assert.match(bundled.contents, /!\[chart\]\(\.\.\/\.\.\/note-media\/0f8fad5b-d9cb-469f-a165-70867728950e\.png\)/);
  assert.match(bundled.contents, /!\[web\]\(https:\/\/example\.com\/a\.png\)/);
  const [plain] = notesToMarkdown(notes, folders);
  assert.ok(plain.contents.includes("AppData"), "a folder export keeps the original path");
});
