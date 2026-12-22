/** Calendar events to iCalendar (RFC 5545). Pure, no I/O. */

export interface IcsEvent {
  id: string;
  title: string;
  description: string;
  location: string;
  /** Epoch ms; end is exclusive. All-day events run local midnight to local midnight. */
  start_at: number;
  end_at: number;
  all_day: boolean;
}

/** Escape a TEXT value: backslash, semicolon, comma and line breaks. */
export function icsText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

const utf8Len = (s: string) => new TextEncoder().encode(s).length;

/** Fold a content line at 75 octets (continuations start with a space), never inside a character. */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let cur = "";
  let size = 0;
  for (const ch of line) {
    const n = utf8Len(ch);
    const limit = parts.length ? 74 : 75;
    if (size + n > limit) { parts.push(cur); cur = ""; size = 0; }
    cur += ch;
    size += n;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

const pad = (n: number) => String(n).padStart(2, "0");
const utc = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
};
const localDate = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
};

export function eventsToIcs(events: IcsEvent[], stamp: number = Date.now()): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Noir//Export//EN", "CALSCALE:GREGORIAN"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.id}@noir`, `DTSTAMP:${utc(stamp)}`);
    if (e.all_day) {
      // DTEND is exclusive; an all-day event always covers at least its first day.
      const start = localDate(e.start_at);
      let end = localDate(e.end_at);
      if (end <= start) { const d = new Date(e.start_at); d.setDate(d.getDate() + 1); end = localDate(d.getTime()); }
      lines.push(`DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`);
    } else {
      lines.push(`DTSTART:${utc(e.start_at)}`, `DTEND:${utc(Math.max(e.end_at, e.start_at))}`);
    }
    lines.push(`SUMMARY:${icsText(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
