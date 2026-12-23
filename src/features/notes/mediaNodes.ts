/**
 * TipTap block nodes for images, videos, and web embeds inside Notes.
 * Vanilla DOM NodeViews keep them lightweight and identical in both the editor and read-only Trash preview.
 */
import { Node, mergeAttributes } from "@tiptap/react";
import { openExternalUrl, resolveMediaSrc, type EmbedKind } from "./media";

const EMBED_HEIGHTS = [260, 380, 560] as const;

function makeBtn(label: string, text: string, onClick: () => void, active = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("data-media-btn", "");
  if (active) b.setAttribute("data-active", "true");
  b.setAttribute("aria-label", label);
  b.title = label;
  b.textContent = text;
  b.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return b;
}

/* ------------------------------------------------------------------ noteImage */

export const NoteImage = Node.create({
  name: "noteImage",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
      width: { default: 100 },
    };
  },

  parseHTML() {
    return [
      {
        tag: "figure[data-type='note-image']",
        getAttrs: (el) => {
          const dom = el as HTMLElement;
          const img = dom.querySelector("img");
          const w = Number(dom.getAttribute("data-width") || "100");
          return {
            src: dom.getAttribute("data-src") || img?.getAttribute("src") || "",
            alt: img?.getAttribute("alt") || "",
            width: Number.isFinite(w) && w >= 20 && w <= 100 ? w : 100,
          };
        },
      },
      {
        tag: "img[src]",
        getAttrs: (el) => {
          const img = el as HTMLImageElement;
          return { src: img.getAttribute("src") || "", alt: img.getAttribute("alt") || "", width: 100 };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const src = String(HTMLAttributes.src || "");
    const alt = String(HTMLAttributes.alt || "");
    const width = Number(HTMLAttributes.width || 100);
    return [
      "figure",
      mergeAttributes({ "data-type": "note-image", "data-src": src, "data-width": String(width) }),
      ["img", { src: resolveMediaSrc(src), alt, style: `width:${width}%` }],
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement("figure");
      dom.setAttribute("data-type", "note-image");
      dom.contentEditable = "false";

      const frame = document.createElement("div");
      frame.setAttribute("data-media-frame", "");

      const img = document.createElement("img");
      img.setAttribute("data-media-img", "");
      img.draggable = false;
      frame.appendChild(img);

      const bar = document.createElement("div");
      bar.setAttribute("data-media-bar", "");

      const updateAttr = (patch: Record<string, unknown>) => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        const nextAttrs = { ...currentAttrs, ...patch };
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, nextAttrs));
      };

      const deleteNode = () => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + currentSize));
        editor.commands.focus();
      };

      let currentAttrs = { ...node.attrs };
      let currentSize = node.nodeSize;

      const sizeBtns: { w: number; el: HTMLButtonElement }[] = [
        { w: 50, el: makeBtn("Half width", "50%", () => updateAttr({ width: 50 })) },
        { w: 75, el: makeBtn("Three-quarter width", "75%", () => updateAttr({ width: 75 })) },
        { w: 100, el: makeBtn("Full width", "100%", () => updateAttr({ width: 100 })) },
      ];
      const cropBtn = makeBtn("Crop & edit image", "Crop", () => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        dom.dispatchEvent(new CustomEvent("noir:crop-image", {
          bubbles: true,
          detail: { pos, src: String(currentAttrs.src || "") },
        }));
      });
      const delBtn = makeBtn("Remove image", "✕", deleteNode);
      delBtn.setAttribute("data-danger", "true");
      bar.append(cropBtn, ...sizeBtns.map((b) => b.el), delBtn);
      frame.appendChild(bar);

      const caption = document.createElement("input");
      caption.type = "text";
      caption.placeholder = "Add a caption…";
      caption.setAttribute("data-media-caption", "");
      caption.setAttribute("aria-label", "Image caption");
      caption.addEventListener("change", () => updateAttr({ alt: caption.value.trim() }));
      caption.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          caption.blur();
          editor.commands.focus();
        }
        e.stopPropagation();
      });
      caption.addEventListener("mousedown", (e) => e.stopPropagation());

      dom.append(frame, caption);

      const paint = () => {
        const src = String(currentAttrs.src || "");
        const alt = String(currentAttrs.alt || "");
        const w = Number(currentAttrs.width || 100);
        const clamped = Number.isFinite(w) ? Math.min(100, Math.max(25, w)) : 100;
        const resolved = resolveMediaSrc(src);
        if (img.getAttribute("src") !== resolved) img.src = resolved;
        img.alt = alt;
        frame.style.width = `${clamped}%`;
        dom.setAttribute("data-has-caption", alt ? "true" : "false");
        bar.style.display = editor.isEditable ? "" : "none";
        caption.readOnly = !editor.isEditable;
        if (document.activeElement !== caption) caption.value = alt;
        for (const sb of sizeBtns) {
          if (clamped === sb.w) sb.el.setAttribute("data-active", "true");
          else sb.el.removeAttribute("data-active");
        }
      };

      paint();

      return {
        dom,
        update: (n) => {
          if (n.type.name !== "noteImage") return false;
          currentAttrs = { ...n.attrs };
          currentSize = n.nodeSize;
          paint();
          return true;
        },
        stopEvent: (e) => e.target === caption || bar.contains(e.target as globalThis.Node),
      };
    };
  },
});

/* ------------------------------------------------------------------ noteVideo */

export const NoteVideo = Node.create({
  name: "noteVideo",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: "" },
      title: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: "figure[data-type='note-video']",
        getAttrs: (el) => {
          const dom = el as HTMLElement;
          return {
            src: dom.getAttribute("data-src") || "",
            title: dom.getAttribute("data-title") || "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const src = String(HTMLAttributes.src || "");
    const title = String(HTMLAttributes.title || "");
    return [
      "figure",
      mergeAttributes({ "data-type": "note-video", "data-src": src, "data-title": title }),
      ["video", { src: resolveMediaSrc(src), controls: "true", preload: "metadata" }],
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement("figure");
      dom.setAttribute("data-type", "note-video");
      dom.contentEditable = "false";

      const frame = document.createElement("div");
      frame.setAttribute("data-media-frame", "");
      frame.setAttribute("data-video-frame", "");

      const video = document.createElement("video");
      video.setAttribute("data-media-video", "");
      video.controls = true;
      video.preload = "metadata";
      video.playsInline = true;
      frame.appendChild(video);

      const bar = document.createElement("div");
      bar.setAttribute("data-media-bar", "");

      let currentAttrs = { ...node.attrs };
      let currentSize = node.nodeSize;

      const delBtn = makeBtn("Remove video", "✕", () => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + currentSize));
        editor.commands.focus();
      });
      delBtn.setAttribute("data-danger", "true");
      bar.appendChild(delBtn);
      frame.appendChild(bar);

      const label = document.createElement("figcaption");
      label.setAttribute("data-media-label", "");

      dom.append(frame, label);

      const paint = () => {
        const src = String(currentAttrs.src || "");
        const title = String(currentAttrs.title || "");
        const resolved = resolveMediaSrc(src);
        if (video.getAttribute("src") !== resolved) video.src = resolved;
        label.textContent = title;
        label.style.display = title ? "" : "none";
        bar.style.display = editor.isEditable ? "" : "none";
      };

      paint();

      return {
        dom,
        update: (n) => {
          if (n.type.name !== "noteVideo") return false;
          currentAttrs = { ...n.attrs };
          currentSize = n.nodeSize;
          paint();
          return true;
        },
        stopEvent: (e) => e.target === video || bar.contains(e.target as globalThis.Node),
      };
    };
  },
});

/* ------------------------------------------------------------------ noteEmbed */

export const NoteEmbed = Node.create({
  name: "noteEmbed",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      url: { default: "" },
      embedUrl: { default: "" },
      kind: { default: "iframe" as EmbedKind },
      title: { default: "" },
      height: { default: null as number | null },
    };
  },

  parseHTML() {
    return [
      {
        tag: "div[data-type='note-embed']",
        getAttrs: (el) => {
          const dom = el as HTMLElement;
          const h = dom.getAttribute("data-height");
          return {
            url: dom.getAttribute("data-url") || "",
            embedUrl: dom.getAttribute("data-embed-url") || "",
            kind: (dom.getAttribute("data-kind") || "iframe") as EmbedKind,
            title: dom.getAttribute("data-title") || "",
            height: h ? Number(h) : null,
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const url = String(HTMLAttributes.url || "");
    const embedUrl = String(HTMLAttributes.embedUrl || "");
    const kind = String(HTMLAttributes.kind || "iframe");
    const title = String(HTMLAttributes.title || "");
    const height = HTMLAttributes.height;
    return [
      "div",
      mergeAttributes({
        "data-type": "note-embed",
        "data-url": url,
        "data-embed-url": embedUrl,
        "data-kind": kind,
        "data-title": title,
        ...(height ? { "data-height": String(height) } : {}),
      }),
      ["a", { href: url, rel: "noopener noreferrer" }, title || url],
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement("div");
      dom.setAttribute("data-type", "note-embed");
      dom.contentEditable = "false";

      const head = document.createElement("div");
      head.setAttribute("data-embed-head", "");

      const titleEl = document.createElement("span");
      titleEl.setAttribute("data-embed-title", "");

      const actions = document.createElement("div");
      actions.setAttribute("data-embed-actions", "");

      let currentAttrs = { ...node.attrs };
      let currentSize = node.nodeSize;

      const updateAttr = (patch: Record<string, unknown>) => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...currentAttrs, ...patch }));
      };

      const sizeBtn = makeBtn("Cycle embed height", "↕", () => {
        const cur = Number(currentAttrs.height || 380);
        const idx = EMBED_HEIGHTS.findIndex((h) => h >= cur);
        const next = EMBED_HEIGHTS[(idx + 1) % EMBED_HEIGHTS.length];
        updateAttr({ height: next });
      });

      const openBtn = makeBtn("Open in browser", "Open ↗", () => {
        const target = String(currentAttrs.url || currentAttrs.embedUrl || "");
        openExternalUrl(target).catch(console.error);
      });

      const delBtn = makeBtn("Remove embed", "✕", () => {
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + currentSize));
        editor.commands.focus();
      });
      delBtn.setAttribute("data-danger", "true");

      actions.append(sizeBtn, openBtn, delBtn);
      head.append(titleEl, actions);

      const frameWrap = document.createElement("div");
      frameWrap.setAttribute("data-embed-wrap", "");

      const iframe = document.createElement("iframe");
      iframe.setAttribute("data-embed-frame", "");
      iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation allow-popups allow-forms");
      iframe.setAttribute("allow", "fullscreen; encrypted-media; picture-in-picture");
      iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      iframe.loading = "lazy";
      iframe.allowFullscreen = true;
      frameWrap.appendChild(iframe);

      dom.append(head, frameWrap);

      const paint = () => {
        const embedUrl = String(currentAttrs.embedUrl || "");
        const title = String(currentAttrs.title || currentAttrs.url || "Embed");
        const height = currentAttrs.height as number | null;
        titleEl.textContent = title;
        iframe.title = title;
        if (embedUrl && iframe.getAttribute("src") !== embedUrl) iframe.src = embedUrl;
        const isAspect = height === null || height === undefined;
        dom.setAttribute("data-aspect", isAspect ? "16-9" : "fixed");
        if (isAspect) {
          frameWrap.style.height = "";
          sizeBtn.style.display = "none";
        } else {
          frameWrap.style.height = `${Math.max(120, Math.min(900, Number(height) || 380))}px`;
          sizeBtn.style.display = editor.isEditable ? "" : "none";
        }
        delBtn.style.display = editor.isEditable ? "" : "none";
      };

      paint();

      return {
        dom,
        update: (n) => {
          if (n.type.name !== "noteEmbed") return false;
          currentAttrs = { ...n.attrs };
          currentSize = n.nodeSize;
          paint();
          return true;
        },
        stopEvent: (e) => head.contains(e.target as globalThis.Node),
      };
    };
  },
});
