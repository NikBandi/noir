/**
 * Collapsible Today cards. Every card starts collapsed (just its header); clicking the title opens it.
 * Open/closed state is remembered per card (setting "today.openCards").
 */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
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
      <button type="button" className={s.cardToggle} aria-expanded={isOpen} onClick={onToggle}>
        <ChevronRight size={12} className={s.cardChevron} aria-hidden />
        {children}
      </button>
    </h2>
  );
}
