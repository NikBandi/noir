/**
 * Floating format bubble over a text selection (shown once the mouse is released).
 * Escape dismisses it; Ctrl+K while it's up edits the link inline.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { onLayoutGlide } from "../../components/caret";
import { posToDOMRect, useEditorState, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { Bold, Code, Heading1, Heading2, Italic, Link2, Quote, Strikethrough, Underline } from "lucide-react";
import { WarmTooltipGroup } from "../../components/reactbits";
import { ColorTools, ICON as I, LinkForm, Sep, Tool, formatState } from "./Toolbar";
import s from "./editor.module.css";

const GAP = 8;
const MARGIN = 8;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export function useSelectionBubble(editor: Editor) {
  const sel = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const { selection } = ed.state;
      if (!ed.isEditable || selection.empty || !(selection instanceof TextSelection)) return null;
      if (selection.$from.parent.type.spec.code || selection.$to.parent.type.spec.code) return null;
      return { from: selection.from, to: selection.to, focused: ed.isFocused, ...formatState(ed) };
    },
  });

  const [dragging, setDragging] = useState(false);
  const [linkMode, setLinkMode] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [, setTick] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const key = sel ? `${sel.from}:${sel.to}` : null;

  // Wait for the mouse to come up before showing, so drag-selecting isn't chased by the bubble.
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (e.button === 0 && editor.view.dom.contains(e.target as Node)) setDragging(true);
    };
    const up = () => setDragging(false);
    document.addEventListener("mousedown", down, true);
    window.addEventListener("mouseup", up, true);
    return () => { document.removeEventListener("mousedown", down, true); window.removeEventListener("mouseup", up, true); };
  }, [editor]);

  // A new selection clears a dismissal and leaves link mode.
  useEffect(() => { setDismissed(null); setLinkMode(false); }, [key]);

  const visible = !!sel && (sel.focused || linkMode) && !dragging && dismissed !== key;

  useEffect(() => {
    if (!visible) return;
    const bump = () => setTick((t) => t + 1);
    window.addEventListener("scroll", bump, true);
    window.addEventListener("resize", bump);
    const offGlide = onLayoutGlide(bump);
    return () => { window.removeEventListener("scroll", bump, true); window.removeEventListener("resize", bump); offGlide(); };
  }, [visible]);

  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 0;
    if (w && w !== width) setWidth(w);
  });

  const state = useRef({ visible, key });
  state.current = { visible, key };

  /** Call from the editor's handleKeyDown. Returns true when the bubble consumed the key. */
  const onKeyDown = (e: KeyboardEvent): boolean => {
    const st = state.current;
    if (!st.visible) return false;
    if (e.key === "Escape") { setDismissed(st.key); return true; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { setLinkMode(true); return true; }
    return false;
  };

  let node: ReactNode = null;
  if (visible && sel) {
    let rect: DOMRect | null = null;
    try { rect = posToDOMRect(editor.view, sel.from, sel.to); } catch { rect = null; }
    const bounds = (editor.view.dom.closest("[data-note-scroll]") ?? document.body).getBoundingClientRect();
    if (rect && rect.bottom > bounds.top && rect.top < bounds.bottom) {
      const h = ref.current?.offsetHeight || 36;
      const w = width || 300;
      const above = rect.top - h - GAP >= bounds.top;
      const top = above ? rect.top - h - GAP : Math.min(rect.bottom + GAP, bounds.bottom - h - GAP);
      const left = clamp(rect.left + rect.width / 2 - w / 2, MARGIN, window.innerWidth - w - MARGIN);
      const c = () => editor.chain().focus();
      const tip = above ? "top" : "bottom";

      node = createPortal(
        <div
          ref={ref}
          className={s.bubble}
          style={{ top, left }}
          role="toolbar"
          aria-label="Format selection"
          onMouseDown={(e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}
        >
          {linkMode ? (
            <LinkForm editor={editor} className={s.bubbleLink} onDone={() => { setLinkMode(false); editor.commands.focus(); }} />
          ) : (
            <WarmTooltipGroup>
              <Tool side={tip} label="Bold" shortcut="Ctrl+B" active={sel.bold} onClick={() => c().toggleBold().run()}><Bold size={I} /></Tool>
              <Tool side={tip} label="Italic" shortcut="Ctrl+I" active={sel.italic} onClick={() => c().toggleItalic().run()}><Italic size={I} /></Tool>
              <Tool side={tip} label="Underline" shortcut="Ctrl+U" active={sel.underline} onClick={() => c().toggleUnderline().run()}><Underline size={I} /></Tool>
              <Tool side={tip} label="Strikethrough" shortcut="Ctrl+Shift+S" active={sel.strike} onClick={() => c().toggleStrike().run()}><Strikethrough size={I} /></Tool>
              <Tool side={tip} label="Inline code" shortcut="Ctrl+E" active={sel.code} onClick={() => c().toggleCode().run()}><Code size={I} /></Tool>
              <Sep />
              <ColorTools editor={editor} a={sel} side={tip} up={above} />
              <Tool side={tip} label="Link" shortcut="Ctrl+K" active={sel.link} onClick={() => setLinkMode(true)}><Link2 size={I} /></Tool>
              <Sep />
              <Tool side={tip} label="Heading 1" shortcut="Ctrl+Alt+1" active={sel.h1} onClick={() => c().toggleHeading({ level: 1 }).run()}><Heading1 size={I} /></Tool>
              <Tool side={tip} label="Heading 2" shortcut="Ctrl+Alt+2" active={sel.h2} onClick={() => c().toggleHeading({ level: 2 }).run()}><Heading2 size={I} /></Tool>
              <Tool side={tip} label="Quote" shortcut="Ctrl+Shift+B" active={sel.quote} onClick={() => c().toggleBlockquote().run()}><Quote size={I} /></Tool>
            </WarmTooltipGroup>
          )}
        </div>,
        document.body,
      );
    }
  }

  return { node, onKeyDown };
}
