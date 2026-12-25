/**
 * Notes to Markdown: TipTap JSON (the schema in src/features/notes/formatting.ts) to GitHub-flavoured Markdown,
 * one file per note, laid out by notebook folder. Pure, no I/O (tests/export.test.ts).
 */

export interface PMNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: PMNode[];
}

export interface ExportFile { path: string; contents: string }

export interface MdNote {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  pinned: boolean;
  created_at: number;
  updated_at: number;
}

export interface MdFolder { id: string; name: string; parent_id: string | null }

const INLINE = new Set(["text", "hardBreak", "image", "mention"]);

/** The longest run of backticks in `s`. */
const longestTicks = (s: string) => Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));

/** Inline code wrapped in more backticks than any run inside it, padded when it starts or ends with one. */
function codeSpan(s: string): string {
  const ticks = "`".repeat(longestTicks(s) + 1);
  const pad = s.startsWith("`") || s.endsWith("`") ? " " : "";
  return `${ticks}${pad}${s}${pad}${ticks}`;
}

/** A link target; one with spaces or parentheses goes in <>, which can't hold < or > or a line break. */
function href(url: string): string {
  if (!/[\s()<>]/.test(url)) return url;
  return `<${url.replace(/[<>\r\n]/g, (c) => encodeURIComponent(c))}>`;
}

/** Rewrites a local media path while one document is converted (see docToMarkdown). */
let mediaSrc: (src: string) => string = (src) => src;

const escapeText = (s: string) => s.replace(/[\\`*_[\]<>~]/g, (c) => `\\${c}`);

function inline(nodes: PMNode[] = []): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "hardBreak") { out += "  \n"; continue; }
    if (n.type !== "text") { out += inline(n.content) || (n.text ?? ""); continue; }
    const marks = n.marks ?? [];
    const has = (t: string) => marks.some((m) => m.type === t);
    let s = has("code") ? codeSpan(n.text ?? "") : escapeText(n.text ?? "");
    if (has("bold")) s = `**${s}**`;
    if (has("italic")) s = `*${s}*`;
    if (has("strike")) s = `~~${s}~~`;
    const link = marks.find((m) => m.type === "link");
    if (link && typeof link.attrs?.href === "string") s = `[${s}](${href(link.attrs.href)})`;
    out += s;
  }
  return out;
}

const indent = (s: string, pad: string) => s.split("\n").map((l, i) => (i && l ? pad + l : l)).join("\n");
const quote = (s: string) => s.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

/**
 * One list item: its first line after the marker, the rest indented under it. A nested list follows tightly;
 * other blocks (a second paragraph) get a blank line so they stay separate paragraphs.
 */
function item(marker: string, n: PMNode): string {
  const kids = (n.content ?? []).map((k) => ({ k, s: block(k) })).filter((x) => x.s);
  const body = kids.map((x, i) => (i === 0 ? "" : LISTS.has(x.k.type) ? "\n" : "\n\n") + x.s).join("");
  return marker + indent(body, " ".repeat(marker.length));
}

const cellInline = (n: PMNode): string => (n.content ?? []).map((c) => (INLINE.has(c.type) ? inline([c]) : cellInline(c))).join(" ");
const cellText = (n: PMNode) => cellInline(n).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim();

function block(n: PMNode): string {
  const kids = n.content ?? [];
  switch (n.type) {
    case "doc": return blocks(kids);
    case "paragraph": return inline(kids);
    case "heading": return `${"#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level) || 1)))} ${inline(kids)}`;
    case "bulletList": return kids.map((k) => item("- ", k)).join("\n");
    case "orderedList": {
      const start = Number(n.attrs?.start) || 1;
      return kids.map((k, i) => item(`${start + i}. `, k)).join("\n");
    }
    case "taskList": return kids.map((k) => item(k.attrs?.checked ? "- [x] " : "- [ ] ", k)).join("\n");
    case "listItem": case "taskItem": return item("- ", n);
    case "codeBlock": {
      const code = kids.map((k) => k.text ?? "").join("");
      const fence = "`".repeat(Math.max(3, longestTicks(code) + 1));
      return `${fence}${typeof n.attrs?.language === "string" ? n.attrs.language : ""}\n${code}\n${fence}`;
    }
    case "blockquote": return quote(blocks(kids));
    case "callout": return quote(`[!${String(n.attrs?.kind ?? "note").toUpperCase()}]\n${blocks(kids)}`);
    case "horizontalRule": return "---";
    case "noteImage": {
      const src = typeof n.attrs?.src === "string" ? n.attrs.src : "";
      const alt = typeof n.attrs?.alt === "string" ? n.attrs.alt : "";
      return src ? `![${escapeText(alt)}](${href(mediaSrc(src))})` : "";
    }
    case "noteVideo": {
      const src = typeof n.attrs?.src === "string" ? n.attrs.src : "";
      const title = typeof n.attrs?.title === "string" && n.attrs.title.trim() ? n.attrs.title.trim() : "Video";
      return src ? `[${escapeText(title)}](${href(mediaSrc(src))})` : "";
    }
    case "noteEmbed": {
      const url = typeof n.attrs?.url === "string" ? n.attrs.url : (typeof n.attrs?.embedUrl === "string" ? n.attrs.embedUrl : "");
      const title = typeof n.attrs?.title === "string" && n.attrs.title.trim() ? n.attrs.title.trim() : url;
      return url ? `[${escapeText(title)}](${href(url)})` : "";
    }
    case "table": {
      const rows = kids.map((r) => (r.content ?? []).map(cellText));
      if (!rows.length) return "";
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
      return [line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n");
    }
    default:
      // Unknown node: keep its text.
      if (n.text) return escapeText(n.text);
      return kids.some((k) => INLINE.has(k.type)) ? inline(kids) : blocks(kids);
  }
}

const blocks = (nodes: PMNode[]) => nodes.map(block).filter((s) => s.trim() !== "").join("\n\n");

/**
 * A TipTap document as Markdown, ending in one newline (empty string for an empty document).
 * `mapMedia` rewrites the src of local images and videos, e.g. to a relative link into an export's media folder.
 */
export function docToMarkdown(doc: PMNode, mapMedia?: (src: string) => string): string {
  mediaSrc = mapMedia ?? ((src) => src);
  try {
    const md = block(doc);
    return md ? `${md}\n` : "";
  } finally {
    mediaSrc = (src) => src;
  }
}

/** The file name of a stored note-media path (`…/note-media/<uuid>.<ext>`), or null for any other link. */
export function noteMediaFile(src: string): string | null {
  const m = /[\\/]note-media[\\/]([0-9a-f-]{36}\.[a-z0-9]{2,5})$/i.exec(src);
  return m ? m[1] : null;
}

// ---- file names --------------------------------------------------------------------------------------

const MAX_NAME = 100;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A name that is safe as one file or folder name on Windows, macOS and Linux. */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g, "").trim().replace(/[. ]+$/, "");
  s = Array.from(s).slice(0, MAX_NAME).join("").trim();
  if (!s) return "Untitled";
  return RESERVED.test(s) ? `${s}_` : s;
}

function folderPaths(folders: MdFolder[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Map<string, string>();
  for (const f of folders) {
    const parts: string[] = [];
    const seen = new Set<string>();
    for (let cur: MdFolder | undefined = f; cur && !seen.has(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
      seen.add(cur.id);
      parts.unshift(safeFileName(cur.name));
    }
    out.set(f.id, parts.join("/"));
  }
  return out;
}

const iso = (ms: number) => new Date(ms).toISOString();

function parseDoc(content: string): PMNode | null {
  if (!content.trim()) return { type: "doc", content: [] };
  try {
    const d = JSON.parse(content) as PMNode;
    return d && typeof d === "object" && typeof d.type === "string" ? d : null;
  } catch { return null; }
}

/**
 * One Markdown file per note, under its folder path, with YAML front matter. Names are unique per folder.
 * With `media`, the notes will sit under `media.under` in an export that also holds `note-media/` at its root,
 * so local images and videos link there relatively instead of to this computer's app data folder.
 */
export function notesToMarkdown(notes: MdNote[], folders: MdFolder[], media?: { under: string }): ExportFile[] {
  const paths = folderPaths(folders);
  const used = new Set<string>();
  return notes.map((n) => {
    const dir = (n.folder_id && paths.get(n.folder_id)) || "";
    const base = safeFileName(n.title);
    let path = "";
    for (let i = 1; ; i++) {
      const name = i === 1 ? base : `${Array.from(base).slice(0, MAX_NAME - 5).join("")} (${i})`;
      path = `${dir ? `${dir}/` : ""}${name}.md`;
      if (!used.has(path.toLowerCase())) break;
    }
    used.add(path.toLowerCase());
    const d = parseDoc(n.content);
    const up = media ? "../".repeat(`${media.under}/${path}`.split("/").length - 1) : "";
    const toBundled = media ? (src: string) => { const f = noteMediaFile(src); return f ? `${up}note-media/${f}` : src; } : undefined;
    const body = d ? docToMarkdown(d, toBundled) : `${n.content}\n`;
    const front = `---\ntitle: ${JSON.stringify(n.title)}\ncreated: ${iso(n.created_at)}\nupdated: ${iso(n.updated_at)}\npinned: ${n.pinned}\n---\n`;
    return { path, contents: body ? `${front}\n${body}` : front };
  });
}
