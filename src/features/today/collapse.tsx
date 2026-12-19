/**
 * Collapsible Today cards. Every card starts collapsed (just its header); clicking the title opens it.
 * Open/closed state is remembered per card (setting "today.openCards").
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, SlidersHorizontal } from "lucide-react";
import { getSetting, setSetting } from "../../lib/settings";
import s from "./Today.module.css";

const KEY = "today.openCards";
let open = new Set<string>();
let loaded: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function useCardOpen(id: string): [boolean, () => void] {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    subs.add(f);
    loaded ??= getSetting<string[]>(KEY, []).then((ids) => { open = new Set(ids); emit(); });
    return () => { subs.delete(f); };
  }, []);
  const toggle = () => {
    open = new Set(open);
    if (open.has(id)) open.delete(id); else open.add(id);
    emit();
    void setSetting(KEY, [...open]);
  };
  return [open.has(id), toggle];
}

/** The card's title as a disclosure button (chevron rotates when open). */
export function CardToggle({ isOpen, onToggle, children }: { isOpen: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <h2 className={s.cardTitle}>
      <button type="button" className={s.cardToggle} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); onToggle(); }}>
        <ChevronRight size={12} className={s.cardChevron} aria-hidden />
        {children}
      </button>
    </h2>
  );
}

export const CARDS = [
  { id: "focus", label: "Focus" },
  { id: "doing", label: "In progress" },
  { id: "note", label: "Quick note" },
  { id: "tasks", label: "Today's tasks" },
  { id: "upnext", label: "Up next" },
  { id: "timeline", label: "Timeline" },
] as const;
export type CardId = (typeof CARDS)[number]["id"];

function setAllOpen(v: boolean, ids: readonly string[]) {
  open = v ? new Set(ids) : new Set();
  emit();
  void setSetting(KEY, [...open]);
}

/**
 * Click anywhere on a collapsed card opens it; on an open card, clicking its header row (not a link/button
 * inside it) closes it. Attach as the card section's onClick.
 */
export function cardClick(e: MouseEvent<HTMLElement>, [isOpen, toggle]: [boolean, () => void]) {
  const target = e.target as HTMLElement;
  if (!isOpen) { e.preventDefault(); toggle(); return; }
  if (target.closest("a, button, input, textarea, select, [role=button], [contenteditable]")) return;
  if (target.closest("[data-card-head]")) toggle();
}

/* ---- which cards are shown (setting "today.hiddenCards") ---- */
const HIDDEN_KEY = "today.hiddenCards";
let hidden = new Set<string>();
let hiddenLoaded: Promise<void> | null = null;
const hiddenSubs = new Set<() => void>();
export function useHiddenCards(): Set<string> {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    hiddenSubs.add(f);
    hiddenLoaded ??= getSetting<string[]>(HIDDEN_KEY, []).then((ids) => { hidden = new Set(ids); hiddenSubs.forEach((g) => g()); });
    return () => { hiddenSubs.delete(f); };
  }, []);
  return hidden;
}
function toggleHidden(id: string) {
  hidden = new Set(hidden);
  if (hidden.has(id)) hidden.delete(id); else hidden.add(id);
  hiddenSubs.forEach((g) => g());
  void setSetting(HIDDEN_KEY, [...hidden]);
}

/** Small toolbar above the grid: expand / collapse all, and a "Cards" menu to choose which cards show. */
export function TodayToolbar() {
  const hiddenNow = useHiddenCards();
  useCardOpen("__toolbar"); // re-render on open/close changes
  const shown = CARDS.filter((c) => !hiddenNow.has(c.id)).map((c) => c.id);
  const allOpen = shown.length > 0 && shown.every((id) => open.has(id));
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  return (
    <div className={s.toolbar}>
      <button type="button" className={s.toolBtn} onClick={() => setAllOpen(!allOpen, shown)}>
        {allOpen ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />} {allOpen ? "Collapse all" : "Expand all"}
      </button>
      <div className={s.menuWrap} ref={ref}>
        <button type="button" className={s.toolBtn} aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <SlidersHorizontal size={13} /> Cards
        </button>
        {menu && (
          <div className={s.cardMenu} role="menu">
            <div className={s.cardMenuTitle}>Show on Today</div>
            {CARDS.map((c) => (
              <label key={c.id} className={s.cardMenuItem}>
                <input type="checkbox" checked={!hiddenNow.has(c.id)} onChange={() => toggleHidden(c.id)} />
                {c.label}
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
