/**
 * App-wide right-click menu (replaces the WebView's browser menu) and a small undo toast.
 *
 * Register actions on any element; the nearest registered ancestor of the click wins and its items
 * show above the automatic text actions (Cut / Copy / Paste / Delete / Select all):
 *
 *   <div {...contextActions(() => [{ label: "Open", icon: <ArrowUpRight />, onSelect: open }, separator, ...])}>
 *   useContextActions(ref, () => [...])            // same, for a ref'd element
 *   openContextMenu({ x, y } | element, items)     // e.g. from a "more" button
 *   toast("Deleted “x”", { undo: () => restore() }) // 5 s toast with Undo
 *   useContextMenuProvider(ref, (e) => [...])     // items computed from the click itself (may be async),
 *                                                  // shown first, e.g. spelling suggestions for the word under the pointer
 *
 * Elements whose own contextmenu handler calls preventDefault() (e.g. the sidebar's Hide menu) are left alone.
 */
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { dur, ease, spring } from "../lib/motion";
import { Check, ChevronRight, ClipboardPaste, Copy, Delete, Scissors, TextSelect } from "lucide-react";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { displayKeys } from "./shortcuts";
import s from "./contextMenu.module.css";

// ---- public types -----------------------------------------------------------------------------------

export interface MenuAction {
  label: string;
  icon?: ReactNode;
  /** Right-aligned hint, e.g. "Ctrl+C". */
  shortcut?: string;
  disabled?: boolean;
  /** Destructive: drawn heavier (and underlined when active), never in color. */
  danger?: boolean;
  /** When defined the item is a checkbox item; true shows a check in the icon slot. */
  checked?: boolean;
  onSelect?: () => void | Promise<unknown>;
  /** Opens a submenu (one level). */
  submenu?: MenuItem[];
}
export interface MenuSeparator { separator: true }
export type MenuItem = MenuAction | MenuSeparator;
export type MenuItems = MenuItem[] | (() => MenuItem[]);

export const separator: MenuSeparator = { separator: true };
const isSep = (i: MenuItem): i is MenuSeparator => "separator" in i;

// ---- registration -----------------------------------------------------------------------------------

interface Entry { el: Element; items: MenuItems }
const registry = new WeakMap<Event, Entry[]>();

function register(ev: Event, el: Element, items: MenuItems) {
  const list = registry.get(ev);
  if (list) list.push({ el, items }); else registry.set(ev, [{ el, items }]);
}

/** Props to spread on an element: `<div {...contextActions(() => items)}>`. */
export function contextActions(items: MenuItems): { onContextMenu: (e: ReactMouseEvent) => void } {
  return { onContextMenu: (e) => register(e.nativeEvent, e.currentTarget, items) };
}

/** Register items for a ref'd element (native listener). */
export function useContextActions(ref: RefObject<HTMLElement | null>, items: MenuItems): void {
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: Event) => register(e, el, () => resolve(latest.current));
    el.addEventListener("contextmenu", on);
    return () => el.removeEventListener("contextmenu", on);
  }, [ref]);
}

const resolve = (items: MenuItems): MenuItem[] => (typeof items === "function" ? items() : items);

// ---- providers: items computed from the click (position, target), shown above everything else ---------

/** Return [] when there's nothing to add for this click; a promise delays the menu (at most PROVIDER_WAIT ms). */
export type MenuProvider = (e: MouseEvent) => MenuItem[] | Promise<MenuItem[]>;
interface ProviderEntry { el: Element; fn: MenuProvider }
const providers = new WeakMap<Event, ProviderEntry[]>();
const PROVIDER_WAIT = 400;

/** Register a click-aware provider on a ref'd element; the nearest one to the click is used. */
export function useContextMenuProvider(ref: RefObject<HTMLElement | null>, provider: MenuProvider): void {
  const latest = useRef(provider);
  latest.current = provider;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: Event) => {
      const entry: ProviderEntry = { el, fn: (ev) => latest.current(ev) };
      const list = providers.get(e);
      if (list) list.push(entry); else providers.set(e, [entry]);
    };
    el.addEventListener("contextmenu", on);
    return () => el.removeEventListener("contextmenu", on);
  }, [ref]);
}

function providerItems(e: MouseEvent): MenuItem[] | Promise<MenuItem[]> {
  const list = providers.get(e);
  if (!list?.length) return [];
  const best = list.reduce((a, b) => (a.el.contains(b.el) ? b : a));
  try {
    const r = best.fn(e);
    if (Array.isArray(r)) return r;
    const timeout = new Promise<MenuItem[]>((ok) => window.setTimeout(() => ok([]), PROVIDER_WAIT));
    return Promise.race([r.catch((err) => { console.error(err); return []; }), timeout]);
  } catch (err) {
    console.error(err);
    return [];
  }
}

/** Nearest registered ancestor of the event target. */
function nearest(list: Entry[] | undefined): Entry | null {
  if (!list?.length) return null;
  return list.reduce((best, e) => (best.el.contains(e.el) ? e : best));
}

// ---- imperative API ---------------------------------------------------------------------------------

type OpenRequest = { x: number; y: number; items: MenuItem[]; keyboard?: boolean };
let openListener: ((r: OpenRequest) => void) | null = null;

/** Open the menu at a point or under an element (keyboard-style: first item active). */
export function openContextMenu(at: { x: number; y: number } | Element, items: MenuItems): void {
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    openListener?.({ x: r.left, y: r.bottom + 2, items: resolve(items), keyboard: true });
  } else {
    openListener?.({ x: at.x, y: at.y, items: resolve(items) });
  }
}

interface ToastState { id: number; message: string; undo?: () => void; ms: number }
let toastListener: ((t: ToastState) => void) | null = null;
let toastSeq = 0;

/** Bottom-centre toast; with `undo` it shows an Undo button. Default 5 s. */
export function toast(message: string, opts: { undo?: () => void; duration?: number } = {}): void {
  toastListener?.({ id: ++toastSeq, message, undo: opts.undo, ms: opts.duration ?? 5000 });
}

// ---- clipboard ----------------------------------------------------------------------------------------

async function readClipboard(): Promise<string> {
  try { return (await readText()) ?? ""; } catch { /* not in Tauri, or empty */ }
  try { return await navigator.clipboard.readText(); } catch { return ""; }
}
async function writeClipboard(text: string): Promise<void> {
  try { await writeText(text); return; } catch { /* fall through */ }
  try { await navigator.clipboard.writeText(text); } catch { /* nothing else to try */ }
}

/** Copy plain text to the system clipboard (for "Copy title"-style actions). */
export const copyText = (text: string): Promise<void> => writeClipboard(text);

// ---- text context -----------------------------------------------------------------------------------

const TEXT_INPUTS = new Set(["", "text", "search", "url", "tel", "email", "password", "number"]);

interface TextCtx {
  kind: "input" | "editable" | "static";
  el: HTMLElement;
  start: number | null;
  end: number | null;
  range: Range | null;
  text: string;
  editable: boolean;
  secret: boolean;
}

function textContext(target: EventTarget | null): TextCtx | null {
  const el = target instanceof Element ? target : null;
  const field = el?.closest<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? null;
  if (field && (field instanceof HTMLTextAreaElement || TEXT_INPUTS.has(field.type))) {
    let start: number | null = null, end: number | null = null;
    try { start = field.selectionStart; end = field.selectionEnd; } catch { /* type=number */ }
    const text = start !== null && end !== null ? field.value.slice(start, end) : "";
    return {
      kind: "input", el: field, start, end, range: null, text,
      editable: !field.readOnly && !field.disabled, secret: field instanceof HTMLInputElement && field.type === "password",
    };
  }
  const sel = window.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  const host = el?.closest<HTMLElement>("[contenteditable]");
  if (host && host.isContentEditable) {
    const inside = !!range && host.contains(range.commonAncestorContainer);
    return {
      kind: "editable", el: host, start: null, end: null, range: inside ? range : null,
      text: inside && sel ? sel.toString() : "", editable: true, secret: false,
    };
  }
  const text = sel && !sel.isCollapsed ? sel.toString() : "";
  if (text.trim() && el instanceof HTMLElement && range && (el.contains(range.commonAncestorContainer) || range.intersectsNode(el))) {
    return { kind: "static", el, start: null, end: null, range, text, editable: false, secret: false };
  }
  return null;
}

/** Put focus and the selection back where they were when the menu opened. */
function restoreSelection(c: TextCtx) {
  if (!c.el.isConnected) return;
  if (c.kind === "input") {
    const f = c.el as HTMLInputElement | HTMLTextAreaElement;
    if (document.activeElement !== f) f.focus({ preventScroll: true });
    if (c.start !== null && c.end !== null) { try { f.setSelectionRange(c.start, c.end); } catch { /* type=number */ } }
    return;
  }
  if (c.kind === "editable" && document.activeElement !== c.el) c.el.focus({ preventScroll: true });
  if (c.range) {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(c.range);
  }
}

function textItems(c: TextCtx): MenuItem[] {
  const has = c.text.length > 0;
  const copy: MenuAction = {
    label: "Copy", icon: <Copy />, shortcut: "Ctrl+C", disabled: !has || c.secret,
    onSelect: async () => {
      restoreSelection(c);
      if (c.kind === "editable" && document.execCommand("copy")) return; // keeps rich text from the editor
      await writeClipboard(c.text);
    },
  };
  const selectAll: MenuAction = {
    label: "Select all", icon: <TextSelect />, shortcut: "Ctrl+A",
    disabled: c.kind === "input" && !(c.el as HTMLInputElement).value,
    onSelect: () => {
      if (c.kind === "input") { const f = c.el as HTMLInputElement; f.focus({ preventScroll: true }); f.select(); return; }
      if (c.kind === "editable") { restoreSelection(c); document.execCommand("selectAll"); return; }
      const r = document.createRange();
      r.selectNodeContents(c.el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    },
  };
  if (!c.editable) return [copy, separator, selectAll];
  return [
    {
      label: "Cut", icon: <Scissors />, shortcut: "Ctrl+X", disabled: !has || c.secret,
      onSelect: async () => {
        restoreSelection(c);
        if (c.kind === "editable" && document.execCommand("cut")) return;
        const write = writeClipboard(c.text);
        document.execCommand("delete");
        await write;
      },
    },
    copy,
    {
      label: "Paste", icon: <ClipboardPaste />, shortcut: "Ctrl+V",
      onSelect: async () => {
        const text = await readClipboard();
        if (!text) return;
        restoreSelection(c);
        document.execCommand("insertText", false, text);
      },
    },
    {
      label: "Delete", icon: <Delete />, shortcut: "Del", disabled: !has,
      onSelect: () => { restoreSelection(c); document.execCommand("delete"); },
    },
    separator,
    selectAll,
  ];
}

/** Drop leading / trailing / doubled separators. */
function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const it of items) {
    if (isSep(it) && (!out.length || isSep(out[out.length - 1]))) continue;
    out.push(it);
  }
  while (out.length && isSep(out[out.length - 1])) out.pop();
  return out;
}

// ---- provider ---------------------------------------------------------------------------------------

interface MenuState {
  id: number;
  x: number;
  y: number;
  items: MenuItem[];
  /** Set when the menu was opened over a text field: focus stays there so the selection survives. */
  text: TextCtx | null;
  /** Element to refocus on close when the menu took focus. */
  returnFocus: HTMLElement | null;
}

const enabledIndexes = (items: MenuItem[]) =>
  items.map((it, i) => (!isSep(it) && !it.disabled ? i : -1)).filter((i) => i >= 0);

function step(items: MenuItem[], from: number, dir: 1 | -1): number {
  const idx = enabledIndexes(items);
  if (!idx.length) return -1;
  if (from < 0) return dir > 0 ? idx[0] : idx[idx.length - 1];
  const pos = idx.indexOf(from);
  if (pos < 0) return idx[0];
  return idx[(pos + dir + idx.length) % idx.length];
}

const PAD = 4;

/**
 * Exit fade for a popup that unmounts instantly (menus). Pass the returned callback as the element's ref
 * (it is stable): when the element unmounts, an inert clone takes its place and fades out (110 ms,
 * out-strong), then removes itself. Live state resets at once, so re-opening mid-fade just works.
 */
export function useExitFade<T extends HTMLElement>(): (el: T | null) => void {
  const last = useRef<T | null>(null);
  return useCallback((el: T | null) => {
    if (el) { last.current = el; return; }
    const old = last.current;
    last.current = null;
    if (!old || document.documentElement.dataset.motion === "off") return;
    const ghost = old.cloneNode(true) as HTMLElement;
    ghost.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    ghost.removeAttribute("id");
    ghost.removeAttribute("role");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    ghost.style.pointerEvents = "none";
    ghost.style.animation = "none"; // don't replay the open animation
    document.body.appendChild(ghost);
    const a = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" });
    const done = () => ghost.remove();
    a.onfinish = done;
    a.oncancel = done;
  }, []);
}

export function ContextMenuProvider({ children }: { children?: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ index: number; active: number } | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [subPos, setSubPos] = useState<{ x: number; y: number } | null>(null);
  const [toastState, setToast] = useState<ToastState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const subRef = useRef<HTMLDivElement | null>(null);
  const menuFade = useExitFade<HTMLDivElement>();
  const subFade = useExitFade<HTMLDivElement>();
  const setMenuEl = useCallback((el: HTMLDivElement | null) => { menuRef.current = el; menuFade(el); }, [menuFade]);
  const setSubEl = useCallback((el: HTMLDivElement | null) => { subRef.current = el; subFade(el); }, [subFade]);
  const seq = useRef(0);
  const lastKeyMenu = useRef(0);
  const clickSeq = useRef(0);

  const st = useRef({ menu, active, sub });
  st.current = { menu, active, sub };

  const close = useCallback((refocus = true) => {
    const m = st.current.menu;
    if (!m) return;
    setMenu(null);
    setSub(null);
    setActive(-1);
    setPos(null);
    setSubPos(null);
    if (refocus && m.returnFocus?.isConnected) m.returnFocus.focus({ preventScroll: true });
  }, []);

  const show = useCallback((x: number, y: number, items: MenuItem[], text: TextCtx | null, keyboard: boolean) => {
    const clean = tidy(items);
    if (!clean.length) { close(false); return; }
    const prev = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setMenu({ id: ++seq.current, x, y, items: clean, text, returnFocus: text ? null : prev });
    setActive(keyboard ? step(clean, -1, 1) : -1);
    setSub(null);
    setPos(null);
    setSubPos(null);
  }, [close]);

  // ---- open on right-click / menu key ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) lastKeyMenu.current = Date.now();
    };
    const onContext = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node) || subRef.current?.contains(e.target as Node)) { e.preventDefault(); return; }
      if (e.defaultPrevented) return; // an element with its own menu handled it
      e.preventDefault();
      const entry = nearest(registry.get(e));
      const text = textContext(e.target);
      const app = entry ? resolve(entry.items) : [];
      const base = [...app, ...(app.length && text ? [separator] : []), ...(text ? textItems(text) : [])];
      const extra = providerItems(e);
      const keyboard = Date.now() - lastKeyMenu.current < 600 || (e.clientX === 0 && e.clientY === 0);
      let { clientX: x, clientY: y } = e;
      if (keyboard) {
        const anchor = text?.range && text.kind !== "input" ? text.range.getBoundingClientRect() : null;
        const target = (text?.el ?? (e.target instanceof Element ? e.target : document.activeElement)) as Element | null;
        const r = anchor && (anchor.width || anchor.height) ? anchor : target?.getBoundingClientRect();
        if (r) { x = r.left + 8; y = r.height > 160 ? r.top + 24 : r.bottom + 2; }
      }
      const open = (pre: MenuItem[]) => show(x, y, [...pre, ...(pre.length ? [separator] : []), ...base], text?.kind === "static" ? null : text, keyboard);
      const id = ++clickSeq.current; // a newer right-click wins over a provider still resolving
      if (Array.isArray(extra)) { open(extra); return; }
      extra.then((pre) => { if (id === clickSeq.current) open(pre); }).catch(console.error);
    };
    openListener = (r) => show(r.x, r.y, r.items, null, !!r.keyboard);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("contextmenu", onContext);
    return () => {
      openListener = null;
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("contextmenu", onContext);
    };
  }, [show]);

  // ---- position: clamp to the viewport (flip left / up like a native menu) ----
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const { offsetWidth: w, offsetHeight: h } = menuRef.current;
    const vw = window.innerWidth, vh = window.innerHeight;
    let x = menu.x, y = menu.y;
    if (x + w > vw - PAD) x = x - w >= PAD ? x - w : Math.max(PAD, vw - w - PAD);
    if (y + h > vh - PAD) y = y - h >= PAD ? y - h : Math.max(PAD, vh - h - PAD);
    setPos({ x, y });
    if (!menu.text) menuRef.current.focus({ preventScroll: true });
  }, [menu]);

  useLayoutEffect(() => {
    if (!sub || !subRef.current || !menuRef.current) { setSubPos(null); return; }
    const item = menuRef.current.querySelector<HTMLElement>(`[data-index="${sub.index}"]`);
    if (!item) return;
    const ir = item.getBoundingClientRect(), mr = menuRef.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = subRef.current;
    const vw = window.innerWidth, vh = window.innerHeight;
    let x = mr.right - 4;
    if (x + w > vw - PAD) x = Math.max(PAD, mr.left - w + 4);
    let y = ir.top - 5;
    if (y + h > vh - PAD) y = Math.max(PAD, vh - h - PAD);
    setSubPos({ x, y });
  }, [sub?.index, sub, menu]);

  // ---- close on outside pointer, scroll, blur, resize ----
  useEffect(() => {
    if (!menu) return;
    const inside = (t: EventTarget | null) => t instanceof Node && (!!menuRef.current?.contains(t) || !!subRef.current?.contains(t));
    const onDown = (e: PointerEvent) => { if (!inside(e.target)) close(false); };
    const onScroll = (e: Event) => { if (!inside(e.target)) close(false); };
    const onBlur = () => close(false);
    const onResize = () => close(false);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
    };
  }, [menu, close]);

  // ---- run an item ----
  const activate = useCallback((level: 0 | 1, index: number, viaKeyboard: boolean) => {
    const { menu: m, sub: sb } = st.current;
    if (!m) return;
    const list = level === 0 ? m.items : sb ? ((m.items[sb.index] as MenuAction).submenu ?? []) : [];
    const it = list[index];
    if (!it || isSep(it) || it.disabled) return;
    if (it.submenu) {
      if (level === 0) { setActive(index); setSub({ index, active: viaKeyboard ? step(it.submenu, -1, 1) : -1 }); }
      return;
    }
    close(true);
    try {
      const r = it.onSelect?.();
      if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch(console.error);
    } catch (err) { console.error(err); }
  }, [close]);

  // ---- keyboard while open ----
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      const { menu: m, active: a, sub: sb } = st.current;
      if (!m) return;
      const subItems = sb ? ((m.items[sb.index] as MenuAction).submenu ?? []) : null;
      const inSub = !!sb && !!subItems && sb.active >= 0;
      const items = inSub ? subItems! : m.items;
      const cur = inSub ? sb!.active : a;
      const setCur = (i: number) => (inSub ? setSub({ ...sb!, active: i }) : (setActive(i), setSub(null)));
      const handled = () => { e.preventDefault(); e.stopPropagation(); };

      if (e.ctrlKey || e.metaKey || e.altKey || e.key === "Tab") { close(e.key === "Tab"); return; } // let shortcuts through
      switch (e.key) {
        case "Escape":
          handled();
          if (inSub) setSub(null); else close(true);
          return;
        case "ArrowDown": handled(); setCur(step(items, cur, 1)); return;
        case "ArrowUp": handled(); setCur(step(items, cur, -1)); return;
        case "Home": handled(); setCur(step(items, -1, 1)); return;
        case "End": handled(); setCur(step(items, -1, -1)); return;
        case "ArrowRight": {
          handled();
          const it = !inSub ? m.items[a] : null;
          if (it && !isSep(it) && it.submenu && !it.disabled) setSub({ index: a, active: step(it.submenu, -1, 1) });
          return;
        }
        case "ArrowLeft":
          handled();
          if (sb) setSub(null);
          return;
        case "Enter": case " ":
          handled();
          if (cur >= 0) activate(inSub ? 1 : 0, cur, true);
          return;
        case "ContextMenu": case "F10":
          return; // reopens at the focused element
        default:
          if (e.key.length === 1) {
            handled();
            const ch = e.key.toLowerCase();
            const idx = enabledIndexes(items);
            const start = Math.max(0, idx.indexOf(cur) + 1);
            const order = [...idx.slice(start), ...idx.slice(0, start)];
            const hit = order.find((i) => (items[i] as MenuAction).label.toLowerCase().startsWith(ch));
            if (hit !== undefined) setCur(hit);
            return;
          }
          if (e.key === "Delete" || e.key === "Backspace") close(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menu, close, activate]);

  // ---- toast ----
  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    toastListener = (t) => {
      window.clearTimeout(toastTimer.current);
      setToast(t);
      toastTimer.current = window.setTimeout(() => setToast(null), t.ms);
    };
    return () => { toastListener = null; window.clearTimeout(toastTimer.current); };
  }, []);

  const renderItems = (items: MenuItem[], level: 0 | 1, cur: number) =>
    items.map((it, i) => {
      if (isSep(it)) return <div key={`sep-${i}`} role="separator" className={s.sep} />;
      const isActive = i === cur;
      const open = level === 0 && sub?.index === i;
      return (
        <button
          key={`${it.label}-${i}`}
          id={`ctx-${level}-${i}`}
          data-index={i}
          type="button"
          tabIndex={-1}
          role={it.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
          aria-checked={it.checked}
          aria-disabled={it.disabled || undefined}
          aria-haspopup={it.submenu ? "menu" : undefined}
          aria-expanded={it.submenu ? open : undefined}
          className={[s.item, (isActive || open) && s.active, it.disabled && s.disabled, it.danger && s.danger].filter(Boolean).join(" ")}
          onMouseEnter={() => {
            if (level === 0) {
              setActive(i);
              if (it.submenu && !it.disabled) setSub({ index: i, active: -1 }); else setSub(null);
            } else if (sub) setSub({ ...sub, active: i });
          }}
          onMouseLeave={() => { if (level === 1 && sub) setSub({ ...sub, active: -1 }); else if (level === 0 && !it.submenu) setActive(-1); }}
          onClick={() => activate(level, i, false)}
          onMouseUp={(e) => { if (e.button === 2) activate(level, i, false); }}
        >
          <span className={s.icon} aria-hidden>{it.checked !== undefined ? (it.checked ? <Check /> : it.icon ?? null) : it.icon}</span>
          <span className={s.label}>{it.label}</span>
          {it.shortcut && <span className={s.shortcut}>{displayKeys(it.shortcut)}</span>}
          {it.submenu && <span className={s.chevron} aria-hidden><ChevronRight /></span>}
        </button>
      );
    });

  const subItems = menu && sub ? ((menu.items[sub.index] as MenuAction).submenu ?? []) : null;
  const swallow = (e: ReactMouseEvent) => e.preventDefault(); // keep focus + text selection where they are

  return (
    <>
      {children}
      {menu && createPortal(
        <>
          <div
            key={menu.id}
            ref={setMenuEl}
            role="menu"
            tabIndex={-1}
            aria-orientation="vertical"
            aria-activedescendant={active >= 0 ? `ctx-0-${active}` : undefined}
            className={s.menu}
            style={{
              left: pos?.x ?? menu.x, top: pos?.y ?? menu.y, visibility: pos ? "visible" : "hidden",
              // Grow from the click point: flipped menus grow from their right / bottom edge.
              transformOrigin: pos ? `${pos.x < menu.x ? "right" : "left"} ${pos.y < menu.y ? "bottom" : "top"}` : undefined,
            }}
            onMouseDown={swallow}
            onContextMenu={swallow}
          >
            {renderItems(menu.items, 0, active)}
          </div>
          {subItems && sub && (
            <div
              ref={setSubEl}
              role="menu"
              aria-orientation="vertical"
              aria-activedescendant={sub.active >= 0 ? `ctx-1-${sub.active}` : undefined}
              className={s.menu}
              style={{
                left: subPos?.x ?? 0, top: subPos?.y ?? 0, visibility: subPos ? "visible" : "hidden",
                transformOrigin: subPos && menuRef.current && subPos.x < menuRef.current.getBoundingClientRect().left ? "right top" : "left top",
              }}
              onMouseDown={swallow}
              onContextMenu={swallow}
            >
              {renderItems(subItems, 1, sub.active)}
            </div>
          )}
        </>,
        document.body,
      )}
      {createPortal(
        <AnimatePresence>
          {toastState && (
            <motion.div key={toastState.id} className={[s.toast, !toastState.undo && s.noUndo].filter(Boolean).join(" ")} role="status"
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: spring.snappy }}
              exit={{ opacity: 0, y: 4, transition: { duration: dur.quick, ease: ease.out } }}>
              <span className={s.toastText}>{toastState.message}</span>
              {toastState.undo && (
                <button type="button" className={s.toastUndo}
                  onClick={() => { toastState.undo?.(); window.clearTimeout(toastTimer.current); setToast(null); }}>
                  Undo
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
