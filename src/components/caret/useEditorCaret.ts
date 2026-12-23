import { useEffect } from "react";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { CaretOverlay, HOST_CLASS } from "./overlay";
import { useSmoothCaretEnabled } from "./caretSetting";
import { onLayoutGlide } from "./layoutGlide";

/**
 * Gliding caret for a TipTap editor. Positions come from ProseMirror's coordsAtPos, which already
 * handles empty blocks, line-wrap boundaries and mixed font sizes. `clipSelector` names the scroll
 * container the caret must stay inside.
 */
export function useEditorCaret(editor: Editor | null, clipSelector?: string) {
  const enabled = useSmoothCaretEnabled();
  useEffect(() => {
    if (!enabled || !editor || editor.isDestroyed) return;
    const view = editor.view;
    const dom = view.dom as HTMLElement;
    const overlay = new CaretOverlay();
    dom.classList.add(HOST_CLASS);
    let raf = 0;
    let instant = false;
    let composing = false;

    const update = () => {
      raf = 0;
      const jump = instant;
      instant = false;
      if (editor.isDestroyed) return;
      const sel = editor.state.selection;
      if (composing || !view.hasFocus() || !sel.empty || !(sel instanceof TextSelection)) { overlay.hide(); return; }
      let c: { left: number; top: number; bottom: number };
      try { c = view.coordsAtPos(sel.head); } catch { overlay.hide(); return; }
      let h = c.bottom - c.top;
      if (!(h > 0)) h = parseFloat(getComputedStyle(dom).fontSize) * 1.3;
      const clipEl = (clipSelector && dom.closest(clipSelector)) || dom.parentElement || dom;
      const clip = clipEl.getBoundingClientRect();
      if (c.bottom < clip.top + 2 || c.top > clip.bottom - 2) { overlay.hide(); return; }
      overlay.place(c.left - 1, c.top, h, jump);
    };
    const schedule = (jump = false) => {
      if (jump) instant = true;
      if (!raf) raf = requestAnimationFrame(update);
    };

    const onTx = () => { overlay.activity(); schedule(); };
    const onFocus = () => schedule(true);
    const onBlur = () => { overlay.hide(); };
    const onScroll = () => schedule(true);
    const onCompStart = () => { composing = true; dom.classList.remove(HOST_CLASS); overlay.hide(); };
    const onCompEnd = () => { composing = false; dom.classList.add(HOST_CLASS); schedule(true); };
    const ro = new ResizeObserver(() => schedule(true));
    // A column toggling beside the editor glides the text sideways: follow it frame by frame, without the spring.
    const offGlide = onLayoutGlide(() => { instant = true; update(); });

    editor.on("transaction", onTx);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    dom.addEventListener("compositionstart", onCompStart);
    dom.addEventListener("compositionend", onCompEnd);
    ro.observe(dom);
    schedule(true);

    return () => {
      cancelAnimationFrame(raf);
      editor.off("transaction", onTx);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      dom.removeEventListener("compositionstart", onCompStart);
      dom.removeEventListener("compositionend", onCompEnd);
      ro.disconnect();
      offGlide();
      dom.classList.remove(HOST_CLASS);
      overlay.destroy();
    };
  }, [editor, enabled, clipSelector]);
}
