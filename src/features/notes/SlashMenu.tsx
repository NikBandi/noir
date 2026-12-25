/** "/" block menu: type a slash at the start of a word, filter, pick with arrows + Enter. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { onLayoutGlide } from "../../components/caret";
import { useEditorState, type ChainedCommands, type Editor } from "@tiptap/react";
import {
  CircleCheck, Code2, Globe, Heading1, Heading2, Heading3, Image, Info, List, ListChecks, ListCollapse, ListOrdered, Minus, Pilcrow, Quote,
  StickyNote, Table, TriangleExclamationPoint, Video,
} from "lucide-react";
import { cx } from "../../components/ui";
import { insertSavedMedia, pickAndImportMedia } from "./media";
import s from "./editor.module.css";

interface SlashActions {
  onEmbed: () => void;
  onError?: (msg: string) => void;
}

interface SlashItem {
  id: string;
  label: string;
  hint: string;
  icon: ReactNode;
  keywords: string;
  run: (c: ChainedCommands) => ChainedCommands;
  custom?: (editor: Editor, actions: SlashActions) => void;
}

const ITEMS: SlashItem[] = [
  { id: "text", label: "Text", hint: "Plain paragraph", icon: <Pilcrow size={16} />, keywords: "paragraph text p", run: (c) => c.setParagraph() },
  { id: "h1", label: "Heading 1", hint: "#", icon: <Heading1 size={16} />, keywords: "h1 heading title big", run: (c) => c.setHeading({ level: 1 }) },
  { id: "h2", label: "Heading 2", hint: "##", icon: <Heading2 size={16} />, keywords: "h2 heading subtitle", run: (c) => c.setHeading({ level: 2 }) },
  { id: "h3", label: "Heading 3", hint: "###", icon: <Heading3 size={16} />, keywords: "h3 heading small", run: (c) => c.setHeading({ level: 3 }) },
  { id: "bullet", label: "Bullet list", hint: "-", icon: <List size={16} />, keywords: "bullet unordered list ul", run: (c) => c.toggleBulletList() },
  { id: "ordered", label: "Numbered list", hint: "1.", icon: <ListOrdered size={16} />, keywords: "numbered ordered list ol", run: (c) => c.toggleOrderedList() },
  { id: "todo", label: "To-do list", hint: "[]", icon: <ListChecks size={16} />, keywords: "todo task checkbox check list", run: (c) => c.toggleTaskList() },
  { id: "quote", label: "Quote", hint: ">", icon: <Quote size={16} />, keywords: "quote blockquote citation", run: (c) => c.toggleBlockquote() },
  { id: "code", label: "Code block", hint: "```", icon: <Code2 size={16} />, keywords: "code block pre snippet", run: (c) => c.toggleCodeBlock() },
  { id: "callout", label: "Callout", hint: "> [!note]", icon: <StickyNote size={16} />, keywords: "callout note admonition aside", run: (c) => c.toggleCallout("note") },
  { id: "info", label: "Info callout", hint: "[!info]", icon: <Info size={16} />, keywords: "callout info tip hint", run: (c) => c.toggleCallout("info") },
  { id: "warning", label: "Warning callout", hint: "[!warning]", icon: <TriangleExclamationPoint size={16} />, keywords: "callout warning caution danger", run: (c) => c.toggleCallout("warning") },
  { id: "success", label: "Success callout", hint: "[!success]", icon: <CircleCheck size={16} />, keywords: "callout success done check", run: (c) => c.toggleCallout("success") },
  { id: "toggle", label: "Toggle block", hint: "", icon: <ListCollapse size={16} />, keywords: "toggle details collapse collapsible fold", run: (c) => c.setDetails() },
  { id: "table", label: "Table", hint: "3×3", icon: <Table size={16} />, keywords: "table grid rows columns", run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  {
    id: "image", label: "Image", hint: "File", icon: <Image size={16} />, keywords: "image picture photo screenshot png jpg paste",
    run: (c) => c,
    custom: (ed, actions) => {
      pickAndImportMedia("image")
        .then((saved) => { if (saved) insertSavedMedia(ed, saved); })
        .catch((err) => actions.onError?.(err instanceof Error ? err.message : String(err)));
    },
  },
  {
    id: "video", label: "Video", hint: "File", icon: <Video size={16} />, keywords: "video clip movie mp4 webm mov media",
    run: (c) => c,
    custom: (ed, actions) => {
      pickAndImportMedia("video")
        .then((saved) => { if (saved) insertSavedMedia(ed, saved); })
        .catch((err) => actions.onError?.(err instanceof Error ? err.message : String(err)));
    },
  },
  {
    id: "embed", label: "Embed", hint: "URL", icon: <Globe size={16} />, keywords: "embed iframe youtube vimeo figma spotify loom codepen web link",
    run: (c) => c,
    custom: (_ed, actions) => actions.onEmbed(),
  },
  { id: "divider", label: "Divider", hint: "---", icon: <Minus size={16} />, keywords: "divider horizontal rule hr line separator", run: (c) => c.setHorizontalRule() },
];

interface SlashMatch { query: string; from: number; to: number }

export function useSlashMenu(editor: Editor, actions: SlashActions) {
  const match = useEditorState({
    editor,
    selector: ({ editor: ed }): SlashMatch | null => {
      if (!ed || !ed.isEditable) return null;
      const sel = ed.state.selection;
      if (!sel.empty) return null;
      const $from = sel.$from;
      if ($from.parent.type.spec.code) return null;
      const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
      const m = /(?:^|\s)\/(\w{0,24})$/.exec(before);
      if (!m) return null;
      return { query: m[1], from: sel.from - m[1].length - 1, to: sel.from };
    },
  });

  const [dismissed, setDismissed] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const [, setTick] = useState(0);

  const items = useMemo(() => {
    if (!match) return [];
    const q = match.query.toLowerCase();
    return q ? ITEMS.filter((i) => i.label.toLowerCase().includes(q) || i.keywords.includes(q)) : ITEMS;
  }, [match]);

  const open = !!match && match.from !== dismissed && items.length > 0;

  // Fresh query → highlight the first item; a new slash clears an old dismissal.
  useEffect(() => { setIndex(0); }, [match?.query, match?.from]);
  useEffect(() => { if (!match) setDismissed(null); }, [match]);

  // Re-anchor while the pane scrolls or the window resizes.
  useEffect(() => {
    if (!open) return;
    const bump = () => setTick((t) => t + 1);
    window.addEventListener("scroll", bump, true);
    window.addEventListener("resize", bump);
    const offGlide = onLayoutGlide(bump);
    return () => { window.removeEventListener("scroll", bump, true); window.removeEventListener("resize", bump); offGlide(); };
  }, [open]);

  const choose = (item: SlashItem) => {
    if (!match) return;
    if (item.custom) {
      editor.chain().focus().deleteRange({ from: match.from, to: match.to }).run();
      item.custom(editor, actions);
      return;
    }
    item.run(editor.chain().focus().deleteRange({ from: match.from, to: match.to })).run();
  };

  const state = useRef({ open, items, index, match });
  state.current = { open, items, index, match };

  /** Call from the editor's handleKeyDown. Returns true when the menu consumed the key. */
  const onKeyDown = (e: KeyboardEvent): boolean => {
    const st = state.current;
    if (!st.open || !st.match || e.isComposing) return false;
    if (e.key === "ArrowDown") { setIndex((st.index + 1) % st.items.length); return true; }
    if (e.key === "ArrowUp") { setIndex((st.index - 1 + st.items.length) % st.items.length); return true; }
    if (e.key === "Enter" || e.key === "Tab") { choose(st.items[Math.min(st.index, st.items.length - 1)]); return true; }
    if (e.key === "Escape") { setDismissed(st.match.from); return true; }
    return false;
  };

  let node: ReactNode = null;
  if (open && match) {
    let coords: { left: number; bottom: number; top: number } | null = null;
    try { coords = editor.view.coordsAtPos(match.from); } catch { coords = null; }
    if (coords) {
      const below = coords.bottom + 320 < window.innerHeight;
      const style = below
        ? { left: coords.left, top: coords.bottom + 6 }
        : { left: coords.left, bottom: window.innerHeight - coords.top + 6 };
      node = createPortal(
        <div className={s.slash} style={style} role="listbox" aria-label="Insert block" onMouseDown={(e) => e.preventDefault()}>
          <div className={s.slashHead}>{match.query ? `Blocks matching “${match.query}”` : "Blocks"}</div>
          {items.map((item, i) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={i === index}
              className={cx(s.slashItem, i === index && s.slashActive)}
              onMouseEnter={() => setIndex(i)}
              onClick={() => choose(item)}
              ref={i === index ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            >
              <span className={s.slashIcon}>{item.icon}</span>
              <span className={s.slashLabel}>{item.label}</span>
              <span className={s.slashHint}>{item.hint}</span>
            </button>
          ))}
        </div>,
        document.body,
      );
    }
  }

  return { node, onKeyDown };
}
