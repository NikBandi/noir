/**
 * The keyboard shortcut registry. Every in-app shortcut goes through here so the "?" sheet and the Ctrl+K palette
 * can list it, and dev builds warn when two shortcuts claim the same keys in the same scope.
 *
 *   useShortcut({ id: "notes.new", keys: "Mod+N", label: "New note", group: "Notes", scope: "notes", run: create });
 *
 * One keydown listener on `document`, bubble phase: React handlers (editors, menus, inputs that stopPropagation)
 * see the key first, and a key they `preventDefault` is left alone. It runs before the window-level
 * listeners in appLockdown, so Ctrl+N / Ctrl+F still reach their shortcut before the browser default is blocked.
 *
 * Shortcuts scoped to a route win over global ones with the same keys (Mod+N is "new" for whichever page is open).
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Route } from "./nav";

export type ShortcutScope = "global" | Route;

export interface ShortcutDef {
  /** Unique id, e.g. "nav.todos". Palette commands run shortcuts by id. */
  id: string;
  /** "Mod+K", "Shift+?", "Escape", "1". Several alternatives: "Mod+F /". Mod is Ctrl (Cmd on macOS). */
  keys: string;
  label: string;
  /** Heading in the shortcuts sheet. */
  group: string;
  scope: ShortcutScope;
  /** Also fire while a text field / contenteditable has focus. Default false (typing always wins). */
  allowInInputs?: boolean;
  /** Also fire while a modal <dialog> or a shortcut overlay is open. Default false. */
  allowInOverlays?: boolean;
  /** Hide from the sheet (still handled). */
  hidden?: boolean;
}

export interface Shortcut extends ShortcutDef {
  /** Return `false` to pass the key on (not handled). Anything else counts as handled: preventDefault. */
  run: (e: KeyboardEvent) => void | boolean;
  /** Only active while this returns true. */
  when?: () => boolean;
}

/* ---------------- key parsing / matching ---------------- */

interface Combo { mod: boolean; shift: boolean; alt: boolean; key: string }

const ALIASES: Record<string, string> = { esc: "Escape", del: "Delete", space: " ", left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown" };

function parseCombo(s: string): Combo {
  const parts = s.split("+");
  // "Mod++" style isn't used; a trailing empty part would mean the key is "+".
  const keyRaw = parts.pop() || "+";
  const c: Combo = { mod: false, shift: false, alt: false, key: ALIASES[keyRaw.toLowerCase()] ?? keyRaw };
  for (const p of parts) {
    const m = p.toLowerCase();
    if (m === "mod" || m === "ctrl" || m === "cmd") c.mod = true;
    else if (m === "shift") c.shift = true;
    else if (m === "alt") c.alt = true;
  }
  return c;
}

/** Alternatives are space separated ("Mod+F /"). */
export const combosOf = (keys: string): Combo[] => keys.trim().split(/\s+/).map(parseCombo);

/** Latin letter from e.key when there is one (AZERTY/Dvorak), else the physical key (non-Latin layouts). */
function eventKey(e: KeyboardEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  if ((e.ctrlKey || e.metaKey || e.altKey) && /^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (e.code === "Backslash" && (e.ctrlKey || e.metaKey)) return "\\";
  if (e.code === "Comma" && (e.ctrlKey || e.metaKey)) return ",";
  return e.key;
}

/** Printable symbols ("?", "/", "[") already encode Shift in the character, so Shift isn't compared for them. */
const isSymbol = (k: string) => k.length === 1 && !/[a-z0-9 ]/i.test(k);

function matches(c: Combo, e: KeyboardEvent): boolean {
  const k = eventKey(e);
  const want = c.key.length === 1 ? c.key.toLowerCase() : c.key;
  if ((k.length === 1 ? k.toLowerCase() : k) !== want) return false;
  if (c.mod !== (e.ctrlKey || e.metaKey) || c.alt !== e.altKey) return false;
  if (!isSymbol(want) && c.shift !== e.shiftKey) return false;
  return true;
}

/* ---------------- display ---------------- */

const KEY_LABEL: Record<string, string> = {
  Escape: "Esc", " ": "Space", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Delete: "Del", Backspace: "Backspace", Enter: "Enter",
};

/** Running on macOS: Mod is Cmd there, and key labels use the ⌥ ⇧ ⌘ symbols. */
export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent || "");

/** Keys of one combo for <kbd> rendering: "Mod+Shift+T" → ["Ctrl", "Shift", "T"], on macOS ["⇧", "⌘", "T"]. */
export function comboParts(combo: string, mac = IS_MAC): string[] {
  const c = parseCombo(combo);
  const out: string[] = [];
  const shift = c.shift && !isSymbol(c.key);
  if (mac) {
    // Apple's order: ⌥ ⇧ ⌘, then the key.
    if (c.alt) out.push("⌥");
    if (shift) out.push("⇧");
    if (c.mod) out.push("⌘");
  } else {
    if (c.mod) out.push("Ctrl");
    if (c.alt) out.push("Alt");
    if (shift) out.push("Shift");
  }
  out.push(KEY_LABEL[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key));
  return out;
}

/** Human label for tooltips: "Mod+K" → "Ctrl+K" (on macOS "⌘K"). Only the first alternative. */
export const formatKeys = (keys: string, mac = IS_MAC) => comboParts(keys.trim().split(/\s+/)[0], mac).join(mac ? "" : "+");

/** A written hint such as "Ctrl+Shift+B" or "Del" (tooltips, menus) for this platform: "⇧⌘B" on macOS. */
export const displayKeys = (hint: string, mac = IS_MAC) => (mac && /^(ctrl|mod|alt|shift)\+/i.test(hint) ? formatKeys(hint, true) : hint);

/** ARIA aria-keyshortcuts value. Mod is Meta on macOS. */
export const ariaKeys = (keys: string, mac = IS_MAC) =>
  keys.trim().split(/\s+/).map((k) => {
    const c = parseCombo(k);
    const parts = comboParts(k, false).filter((p) => p !== "Ctrl" && p !== "Alt" && p !== "Shift");
    const mods = [c.mod ? (mac ? "Meta" : "Control") : "", c.alt ? "Alt" : "", c.shift && !isSymbol(c.key) ? "Shift" : ""].filter(Boolean);
    return [...mods, ...parts].join("+");
  }).join(" ");

/* ---------------- registry ---------------- */

const live = new Map<symbol, Shortcut>(); // insertion order = registration order
const docs = new Map<string, ShortcutDef>(); // documented-only: handled elsewhere (component onKeyDown, Today, Focus)
const subs = new Set<() => void>();
let version = 0;
let currentRoute: Route = "today";
let overlayCount = 0;
const waiting = new Map<string, Array<() => void>>();

const emit = () => { version++; subs.forEach((f) => f()); };

/** Kept current by <ShortcutsHost>; route-scoped shortcuts only fire on their route. */
export function setShortcutRoute(r: Route) { currentRoute = r; }
/** Palette / sheet open: ordinary shortcuts pause. */
export function setShortcutOverlay(open: boolean) { overlayCount = Math.max(0, overlayCount + (open ? 1 : -1)); }

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || !!t.closest("[role=spinbutton]"));

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.key === "Process") return;
  const typing = isTyping(e.target);
  const overlay = overlayCount > 0 || !!document.querySelector("dialog[open]");
  const all = [...live.values()].reverse(); // newest first
  const ordered = [...all.filter((s) => s.scope === currentRoute), ...all.filter((s) => s.scope === "global")];
  for (const s of ordered) {
    if (typing && !s.allowInInputs) continue;
    if (overlay && !s.allowInOverlays) continue;
    if (!combosOf(s.keys).some((c) => matches(c, e))) continue;
    if (s.when && !s.when()) continue;
    if (s.run(e) === false) continue;
    e.preventDefault();
    return;
  }
}

let installed = false;
function install() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("keydown", onKeyDown);
}

function checkConflicts(next: ShortcutDef) {
  if (!import.meta.env.DEV) return;
  const pool: ShortcutDef[] = [...live.values(), ...docs.values()];
  for (const other of pool) {
    if (other.id === next.id || other.scope !== next.scope) continue;
    for (const a of combosOf(next.keys)) {
      for (const b of combosOf(other.keys)) {
        if (a.mod === b.mod && a.alt === b.alt && a.key.toLowerCase() === b.key.toLowerCase() && (isSymbol(a.key) || a.shift === b.shift)) {
          console.warn(`[shortcuts] "${next.id}" and "${other.id}" both use ${formatKeys(next.keys)} in scope "${next.scope}".`);
        }
      }
    }
  }
}

function register(s: Shortcut): () => void {
  install();
  checkConflicts(s);
  const key = Symbol(s.id);
  live.set(key, s);
  emit();
  const q = waiting.get(s.id);
  if (q) { waiting.delete(s.id); queueMicrotask(() => q.forEach((f) => f())); }
  return () => { live.delete(key); emit(); };
}

/** Document a shortcut that's handled outside the registry (a component's own onKeyDown, or not migrated yet). */
export function documentShortcuts(list: ShortcutDef[]) {
  for (const d of list) { checkConflicts(d); docs.set(d.id, d); }
  emit();
}

/** Find the newest live registration with this id. */
function find(id: string): Shortcut | undefined {
  return [...live.values()].reverse().find((s) => s.id === id);
}

/** Is the shortcut registered and usable right now (route + `when`)? */
export function canRun(id: string): boolean {
  const s = find(id);
  return !!s && (s.scope === "global" || s.scope === currentRoute) && (!s.when || s.when());
}

/** Run a shortcut by id, as if its keys were pressed. Returns false when it isn't registered / active. */
export function runShortcut(id: string): boolean {
  const s = find(id);
  if (!s || (s.scope !== "global" && s.scope !== currentRoute) || (s.when && !s.when())) return false;
  return s.run(new KeyboardEvent("keydown")) !== false;
}

/**
 * Run `id` once it's registered (e.g. after navigating to the page that owns it). Gives up after `timeoutMs`.
 * The page's screen mounts on the next render, so this is how "New todo" from the palette reaches the Todos page.
 */
export function runShortcutWhenReady(id: string, timeoutMs = 1500) {
  const attempt = () => runShortcut(id);
  // The route changes in the same tick; give React a frame to commit the new screen first.
  requestAnimationFrame(() => {
    if (attempt()) return;
    let done = false;
    const q = waiting.get(id) ?? [];
    const fn = () => { if (!done) { done = true; requestAnimationFrame(attempt); } };
    q.push(fn);
    waiting.set(id, q);
    window.setTimeout(() => { done = true; }, timeoutMs);
  });
}

export interface ListedShortcut extends ShortcutDef { live: boolean }

/** Every shortcut for the sheet / palette, deduped by id (live registrations win over docs). */
export function listShortcuts(): ListedShortcut[] {
  const byId = new Map<string, ListedShortcut>();
  for (const d of docs.values()) byId.set(d.id, { ...d, live: false });
  for (const s of live.values()) {
    const { run: _r, when: _w, ...def } = s;
    byId.set(s.id, { ...def, live: true });
  }
  return [...byId.values()].filter((s) => !s.hidden);
}

/** Re-renders when shortcuts register / unregister. */
export function useShortcutList(): ListedShortcut[] {
  const v = useSyncExternalStore(subscribe, () => version);
  if (!memo || memo.v !== v) memo = { v, list: listShortcuts() };
  return memo.list;
}
let memo: { v: number; list: ListedShortcut[] } | null = null;
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** Keys for an id, for tooltip hints: `shortcutKeys("nav.todos")` → "Ctrl+2". */
export function shortcutKeys(id: string): string | undefined {
  const s = find(id) ?? docs.get(id);
  return s ? formatKeys(s.keys) : undefined;
}

/**
 * Register a shortcut while the component is mounted. `run` / `when` may change every render (read through a ref);
 * the registration itself only changes when the definition (id, keys, scope, label, flags) does.
 */
export function useShortcut(s: Shortcut & { enabled?: boolean }): void {
  const ref = useRef(s);
  ref.current = s;
  const { id, keys, label, group, scope, allowInInputs, allowInOverlays, hidden, enabled = true } = s;
  useEffect(() => {
    if (!enabled) return;
    return register({
      id, keys, label, group, scope, allowInInputs, allowInOverlays, hidden,
      run: (e) => ref.current.run(e),
      when: () => (ref.current.when ? ref.current.when() : true),
    });
  }, [id, keys, label, group, scope, allowInInputs, allowInOverlays, hidden, enabled]);
}
