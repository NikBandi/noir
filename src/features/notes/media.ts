/**
 * Media & embed helpers for Notes: local file storage via Tauri, asset URL resolution,
 * native file pickers, and smart embed URL parsing (YouTube, Vimeo, Loom, Figma, Spotify, CodePen, https).
 */
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Editor } from "@tiptap/react";

export interface SavedMedia {
  path: string;
  kind: "image" | "video";
  mime: string;
  name: string;
}

export type EmbedKind = "youtube" | "vimeo" | "loom" | "figma" | "spotify" | "codepen" | "iframe";

export type ParsedEmbed =
  | { kind: "image"; src: string; alt: string }
  | { kind: "video"; src: string; title: string }
  | { kind: EmbedKind; url: string; embedUrl: string; title: string; height: number | null };

const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"];
const VIDEO_EXTS = ["mp4", "m4v", "webm", "mov", "ogv", "ogg"];
/** Same limits as note_media.rs: checked here first so a huge file is never read into memory. */
const MAX_BYTES = { image: 50 * 1024 * 1024, video: 250 * 1024 * 1024 };

/** Resolve a stored media `src`: remote/data/blob URLs pass through; local paths go through Tauri's asset protocol. */
export function resolveMediaSrc(src: string): string {
  if (!src) return "";
  if (/^(https?:|data:|blob:|asset:)/i.test(src)) return src;
  try {
    return convertFileSrc(src);
  } catch {
    return src;
  }
}

/** Save raw pasted or dropped image/video bytes to `<app_data_dir>/note-media/`. */
export async function saveMediaFile(file: File): Promise<SavedMedia> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const kind = file.type.startsWith("video/") || VIDEO_EXTS.includes(ext) ? "video" : "image";
  if (file.size > MAX_BYTES[kind]) {
    throw new Error(`That ${kind} is ${Math.ceil(file.size / 1048576)} MB. ${kind}s can be at most ${MAX_BYTES[kind] / 1048576} MB.`);
  }
  // Raw body: the bytes cross as-is (a JSON number array would be several times the file's size).
  return invoke<SavedMedia>("note_media_save_bytes", new Uint8Array(await file.arrayBuffer()), {
    headers: { "x-noir-mime": encodeURIComponent(file.type), "x-noir-name": encodeURIComponent(file.name) },
  });
}

/** True when a clipboard/drag `File` looks like an image or video we accept. */
export function isMediaFile(file: File): boolean {
  if (file.type.startsWith("image/") || file.type.startsWith("video/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.includes(ext) || VIDEO_EXTS.includes(ext);
}

/** Open the system file picker for images or videos (opened by Rust), copy into note-media, and return the saved record. */
export function pickAndImportMedia(kind: "image" | "video"): Promise<SavedMedia | null> {
  return invoke<SavedMedia | null>("note_media_pick_import", { kind });
}

/** Open an external URL in the user's default browser. */
export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    await invoke("oauth_open_link", { url });
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/** Turn a user-entered URL into a structured embed, direct image, or direct video spec. Returns null if invalid. */
export function parseEmbedInput(rawInput: string): ParsedEmbed | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Support pasting an <iframe src="..."> snippet too.
  const iframeMatch = /<iframe[^>]+src=["']([^"']+)["']/i.exec(trimmed);
  const candidate = iframeMatch ? iframeMatch[1].trim() : trimmed;
  const withScheme = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;

  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^www\./i, "").toLowerCase();
  const path = u.pathname;
  const lowerPath = path.toLowerCase();

  // Direct image URL
  if (IMAGE_EXTS.some((e) => lowerPath.endsWith(`.${e}`))) {
    return { kind: "image", src: u.toString(), alt: "" };
  }
  // Direct video URL
  if (VIDEO_EXTS.some((e) => lowerPath.endsWith(`.${e}`))) {
    const title = decodeURIComponent(path.split("/").pop() || "");
    return { kind: "video", src: u.toString(), title };
  }

  // YouTube (watch, shorts, live, youtu.be, embed)
  if (host === "youtu.be") {
    const id = path.split("/").filter(Boolean)[0];
    if (id) {
      return {
        kind: "youtube",
        url: u.toString(),
        embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
        title: "YouTube",
        height: null,
      };
    }
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
    const v = u.searchParams.get("v");
    const seg = path.split("/").filter(Boolean);
    const id = v || (seg[0] === "embed" || seg[0] === "shorts" || seg[0] === "live" ? seg[1] : null);
    if (id) {
      return {
        kind: "youtube",
        url: u.toString(),
        embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
        title: "YouTube",
        height: null,
      };
    }
  }

  // Vimeo
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = /(?:video\/)?(\d+)/.exec(path);
    if (m) {
      return {
        kind: "vimeo",
        url: u.toString(),
        embedUrl: `https://player.vimeo.com/video/${m[1]}`,
        title: "Vimeo",
        height: null,
      };
    }
  }

  // Loom
  if (host === "loom.com") {
    const m = /\/(?:share|embed)\/([a-zA-Z0-9]+)/.exec(path);
    if (m) {
      return {
        kind: "loom",
        url: u.toString(),
        embedUrl: `https://www.loom.com/embed/${m[1]}`,
        title: "Loom",
        height: null,
      };
    }
  }

  // Figma
  if (host === "figma.com") {
    return {
      kind: "figma",
      url: u.toString(),
      embedUrl: `https://www.figma.com/embed?embed_host=noir&url=${encodeURIComponent(u.toString())}`,
      title: "Figma",
      height: 420,
    };
  }

  // Spotify
  if (host === "open.spotify.com") {
    const seg = path.split("/").filter(Boolean);
    const clean = seg[0] === "embed" ? seg.slice(1) : seg;
    if (clean.length >= 2) {
      const kindSeg = clean[0];
      const h = kindSeg === "track" ? 152 : 352;
      return {
        kind: "spotify",
        url: u.toString(),
        embedUrl: `https://open.spotify.com/embed/${clean.join("/")}`,
        title: "Spotify",
        height: h,
      };
    }
  }

  // CodePen
  if (host === "codepen.io") {
    const m = /^\/([^/]+)\/(?:pen|embed|details)\/([^/]+)/.exec(path);
    if (m) {
      return {
        kind: "codepen",
        url: u.toString(),
        embedUrl: `https://codepen.io/${m[1]}/embed/${m[2]}?default-tab=result`,
        title: "CodePen",
        height: 400,
      };
    }
  }

  // Generic HTTPS iframe (upgrades http to https only when needed; CSP allows https:)
  const finalUrl = u.protocol === "http:" ? u.toString().replace(/^http:\/\//i, "https://") : u.toString();
  return {
    kind: "iframe",
    url: u.toString(),
    embedUrl: finalUrl,
    title: host,
    height: 380,
  };
}

/** Insert a saved image/video record into the TipTap editor at `pos` (or the current selection). */
export function insertSavedMedia(editor: Editor, saved: SavedMedia, pos?: number): void {
  const node =
    saved.kind === "video"
      ? { type: "noteVideo", attrs: { src: saved.path, title: saved.name } }
      : { type: "noteImage", attrs: { src: saved.path, alt: "", width: 100 } };
  const chain = editor.chain().focus();
  if (typeof pos === "number") {
    chain.insertContentAt(pos, [node, { type: "paragraph" }]).run();
  } else {
    chain.insertContent([node, { type: "paragraph" }]).run();
  }
}

/** Insert a parsed embed (or direct image/video) into the TipTap editor. */
export function insertParsedEmbed(editor: Editor, parsed: ParsedEmbed): void {
  const node =
    parsed.kind === "image"
      ? { type: "noteImage", attrs: { src: parsed.src, alt: parsed.alt, width: 100 } }
      : parsed.kind === "video"
        ? { type: "noteVideo", attrs: { src: parsed.src, title: parsed.title } }
        : {
            type: "noteEmbed",
            attrs: {
              url: parsed.url,
              embedUrl: parsed.embedUrl,
              kind: parsed.kind,
              title: parsed.title,
              height: parsed.height,
            },
          };
  editor.chain().focus().insertContent([node, { type: "paragraph" }]).run();
}
