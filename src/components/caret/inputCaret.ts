/**
 * Gliding caret for plain <input>/<textarea> anywhere in the app, via a hidden mirror element that
 * reproduces the field's text layout to measure where the caret sits. Opt out with data-native-caret
 * on the field or an ancestor. Password/number/date inputs keep the native caret.
 */
import { CaretOverlay, HOST_CLASS } from "./overlay";
import { isSmoothCaretEnabled, subscribeSmoothCaret } from "./caretSetting";

type Field = HTMLInputElement | HTMLTextAreaElement;
const TEXT_TYPES = new Set(["text", "search", "url", "email", "tel"]);
const COPY = [
  "boxSizing", "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "lineHeight", "fontFamily",
  "fontFeatureSettings", "fontKerning", "textAlign", "textTransform", "textIndent", "letterSpacing", "wordSpacing",
  "tabSize", "wordBreak", "overflowWrap", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "direction",
] as const;

function eligible(el: Element | null): el is Field {
  if (!el || el.closest("[data-native-caret], .ProseMirror")) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && TEXT_TYPES.has(el.type);
}

let mirror: HTMLDivElement | null = null;

/** Viewport rect of the caret at `pos` in `el` (null if it can't be measured). */
function measure(el: Field, pos: number): { x: number; y: number; h: number } | null {
  const cs = getComputedStyle(el);
  mirror ??= document.createElement("div");
  const m = mirror;
  if (!m.isConnected) document.body.appendChild(m);
  const st = m.style;
  for (const p of COPY) st[p] = cs[p];
  st.position = "fixed"; st.left = "-10000px"; st.top = "0"; st.visibility = "hidden";
  st.border = "0"; st.margin = "0"; st.overflow = "hidden"; st.boxSizing = "content-box";
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const isArea = el instanceof HTMLTextAreaElement;
  st.whiteSpace = isArea ? "pre-wrap" : "pre";
  // The content-box width for inputs too, so a copied right/center text-align lands the text (and the
  // marker) where the field draws it; with white-space: pre, overflowing text still starts at the left.
  st.width = `${Math.max(0, el.clientWidth - padX)}px`;
  st.height = "auto";
  m.textContent = el.value.slice(0, pos);
  const marker = document.createElement("span");
  marker.textContent = el.value.slice(pos, pos + 1).replace(/\n/, "") || "\u200b";
  m.appendChild(marker);
  const r = marker.getClientRects()[0];
  const base = m.getBoundingClientRect();
  if (!r) return null;
  const box = el.getBoundingClientRect();
  const fontSize = parseFloat(cs.fontSize);
  const h = Math.min(r.height || fontSize * 1.25, fontSize * 1.4);
  // Border widths from computed style, NOT clientLeft/clientTop: Chromium/WebView2 reports an <input>'s
  // clientLeft as border + padding, which double-counted the padding (caret ~30px right in search fields).
  const bl = parseFloat(cs.borderLeftWidth) || 0;
  const bt = parseFloat(cs.borderTopWidth) || 0;
  const x = box.left + bl + (r.left - base.left) - el.scrollLeft;
  const y = isArea
    ? box.top + bt + (r.top - base.top) + (r.height - h) / 2 - el.scrollTop
    : box.top + (box.height - h) / 2;
  if (x < box.left - 1 || x > box.right + 1 || y + h < box.top || y > box.bottom) return null;
  return { x: x - 1, y, h };
}

let installed = false;

/** Installs once; follows the "Smooth caret" setting live. */
export function installInputCaret() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  let overlay: CaretOverlay | null = null;
  let field: Field | null = null;
  let raf = 0;
  let instant = false;
  let composing = false;
  let watch = 0;

  const update = () => {
    raf = 0;
    const jump = instant;
    instant = false;
    if (!overlay || !field) return;
    if (composing || document.activeElement !== field || field.selectionStart === null || field.selectionStart !== field.selectionEnd) {
      overlay.hide(); return;
    }
    const at = measure(field, field.selectionStart);
    if (!at) { overlay.hide(); return; }
    overlay.place(at.x, at.y, at.h, jump);
  };
  const schedule = (jump = false) => { if (jump) instant = true; if (!raf) raf = requestAnimationFrame(update); };
  const onActivity = () => { overlay?.activity(); schedule(); };
  // Enter usually submits, and the app then clears the field from code: that fires no event the caret hears.
  // So after Enter, watch the value for up to ~1s (a frame at a time) and re-place the caret once it changes.
  const onEnter = (e: Event) => {
    if ((e as KeyboardEvent).key !== "Enter" || !field) return;
    const el = field, before = el.value;
    let frames = 60;
    cancelAnimationFrame(watch);
    const look = () => {
      if (el.value !== before) { schedule(); return; }
      if (--frames > 0) watch = requestAnimationFrame(look);
    };
    watch = requestAnimationFrame(look);
  };
  const onScroll = () => schedule(true);
  const onCompStart = () => { composing = true; field?.classList.remove(HOST_CLASS); overlay?.hide(); };
  const onCompEnd = () => { composing = false; field?.classList.add(HOST_CLASS); schedule(true); };

  const detach = () => {
    if (!field) return;
    field.classList.remove(HOST_CLASS);
    field.removeEventListener("input", onActivity);
    field.removeEventListener("keydown", onEnter);
    cancelAnimationFrame(watch);
    field.removeEventListener("keydown", onActivity);
    field.removeEventListener("scroll", onScroll);
    field.removeEventListener("compositionstart", onCompStart);
    field.removeEventListener("compositionend", onCompEnd);
    field = null;
    composing = false;
    overlay?.hide();
  };
  const attach = (el: Field) => {
    detach();
    field = el;
    el.classList.add(HOST_CLASS);
    el.addEventListener("input", onActivity);
    el.addEventListener("keydown", onEnter);
    el.addEventListener("keydown", onActivity);
    el.addEventListener("scroll", onScroll);
    el.addEventListener("compositionstart", onCompStart);
    el.addEventListener("compositionend", onCompEnd);
    schedule(true);
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!isSmoothCaretEnabled()) return;
    if (eligible(e.target as Element)) attach(e.target as Field);
    else detach();
  };
  const onFocusOut = (e: FocusEvent) => { if (e.target === field) detach(); };
  const onSelection = () => { if (field && document.activeElement === field) { overlay?.activity(); schedule(); } };

  const sync = () => {
    if (isSmoothCaretEnabled()) {
      overlay ??= new CaretOverlay();
      if (eligible(document.activeElement)) attach(document.activeElement as Field);
    } else {
      detach();
      overlay?.destroy();
      overlay = null;
    }
  };

  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("selectionchange", onSelection);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onScroll);
  // A field inside an opening popover/dialog is measured mid-animation; measure again once it settles.
  const onSettle = (e: Event) => {
    if (field && e.target instanceof Node && e.target.contains(field)) schedule(true);
  };
  document.addEventListener("animationend", onSettle, true);
  document.addEventListener("transitionend", onSettle, true);
  subscribeSmoothCaret(sync);
  sync();
}
