/**
 * Make the WebView behave like a native app, not a web page:
 * - no browser context menu (no Inspect / Reload; ContextMenuProvider draws our own),
 * - browser accelerator keys (devtools, reload, print, find, history, zoom, caret browsing...) do nothing,
 * - no Ctrl+wheel zoom, no back/forward mouse buttons, no middle-click autoscroll,
 * - links and images can't be dragged out, and nothing dropped on the window navigates it.
 *
 * Listeners only ever call preventDefault(); they never stop propagation, so app shortcuts still run.
 * Keys the app may use (Ctrl+F, Ctrl+S, Ctrl+N...) are checked in the bubble phase and only
 * blocked when no app handler already claimed them. Opt-ins: `data-allow-drag` / `data-allow-drop`.
 */

let installed = false;

const isEditable = (t: EventTarget | null): boolean => {
  const el = t instanceof Element ? t : null;
  if (!el) return false;
  if (el.closest("input, textarea, select")) return true;
  const host = el.closest<HTMLElement>("[contenteditable]");
  return !!host && host.isContentEditable;
};

/**
 * Normalised key: a lowercase letter for letter keys, else e.key. A Latin e.key wins (respects AZERTY/Dvorak);
 * on non-Latin layouts (Cyrillic, Greek, ...) e.key is e.g. "к", so fall back to the physical e.code ("KeyR").
 */
function keyOf(e: KeyboardEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

/** Browser defaults that are never app shortcuts. Blocked in the capture phase. */
function isHardBlocked(e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = keyOf(e);
  if (k === "F12" || k === "F5" || k === "F7" || k === "BrowserBack" || k === "BrowserForward" || k === "BrowserRefresh") return true;
  if (ctrl && e.shiftKey && !e.altKey && (k === "i" || k === "j" || k === "c")) return true; // devtools / console / inspect element
  if (ctrl && !e.altKey && k === "r") return true;                                            // reload, hard reload
  if (e.altKey && !ctrl && (k === "ArrowLeft" || k === "ArrowRight")) return true;           // history back / forward
  if (ctrl && !e.altKey && (k === "=" || k === "+" || k === "-" || k === "_" || k === "0" ||
    e.code === "NumpadAdd" || e.code === "NumpadSubtract" || e.code === "Numpad0")) return true; // zoom
  return false;
}

/** Browser defaults an app handler might claim first. Blocked in the bubble phase if still unhandled. */
function isSoftBlocked(e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = keyOf(e);
  if (k === "F3") return true; // find next
  if (!ctrl || e.altKey) return false;
  if (e.shiftKey) return k === "g" || k === "n" || k === "t" || k === "o" || k === "Delete"; // find prev, new window, ...
  // print, find, find next, history, save, open, downloads, view source, new window, new tab
  return k === "p" || k === "f" || k === "g" || k === "h" || k === "s" || k === "o" || k === "j" || k === "u" || k === "n" || k === "t";
}

export function installAppLockdown(): void {
  if (installed) return;
  installed = true;
  const w = window;

  // Context menu: the bubble phase on window runs after React's root listener and after
  // ContextMenuProvider's document listener, so app menus see the event first.
  w.addEventListener("contextmenu", (e) => { e.preventDefault(); });

  w.addEventListener("keydown", (e) => { if (isHardBlocked(e)) e.preventDefault(); }, true);
  w.addEventListener("keydown", (e) => { if (!e.defaultPrevented && isSoftBlocked(e)) e.preventDefault(); });

  // Ctrl+wheel / pinch zoom.
  w.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false, capture: true });

  // Mouse back/forward buttons navigate history; middle click starts autoscroll or opens links in a new window.
  const blockAux = (e: MouseEvent) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
    else if (e.button === 1 && !isEditable(e.target)) e.preventDefault();
  };
  w.addEventListener("mousedown", blockAux, true);
  w.addEventListener("mouseup", blockAux, true);
  w.addEventListener("auxclick", (e) => { e.preventDefault(); }, true);
  // Shift/Ctrl+click on a link would open a browser window.
  w.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (a && (e.shiftKey || e.ctrlKey || e.metaKey)) e.preventDefault();
  }, true);

  // Drag out: links, images and page text can't be dragged out of the app.
  w.addEventListener("dragstart", (e) => {
    const el = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement ?? null;
    if (!el) return;
    if (el.closest("[data-allow-drag]")) return;
    if (isEditable(el)) return;                       // text moves inside the note editor / inputs
    if (el.closest("[draggable='true']") && !el.closest("a[href], img")) return;
    e.preventDefault();
  }, true);

  // Drop in: nothing dropped on the window may navigate it. Editors and opted-in zones handle their own drops.
  const guardDrop = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest("[data-allow-drop]")) return;
    const files = !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    if (!files && isEditable(el)) return;
    e.preventDefault();
    if (e.type === "dragover" && e.dataTransfer) e.dataTransfer.dropEffect = "none";
  };
  w.addEventListener("dragover", guardDrop);
  w.addEventListener("drop", guardDrop);
}
