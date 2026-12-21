/** The task panel's dropdown (Subject, Repeat): a button showing the current choice and a listbox under it. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "../../components/ui";
import s from "./DetailPanel.module.css";

export interface MenuOption<T> { value: T; label: ReactNode }

export function MenuSelect<T extends string | null>({ label, value, options, onPick, empty }: {
  label: string;
  value: T;
  options: MenuOption<T>[];
  onPick: (v: T) => void;
  /** Shown in the list when there are no options. */
  empty?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); } };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey, true); };
  }, [open]);

  const current = options.find((o) => o.value === value);
  return (
    <div className={s.menuWrap} ref={ref}>
      <button type="button" className={s.select} aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {current?.label}
        <ChevronDown size={14} className={s.chev} />
      </button>
      {open && (
        <ul className={s.menu} role="listbox" aria-label={label}>
          {options.map((o) => (
            <li key={String(o.value)} role="option" aria-selected={o.value === value}>
              <button type="button" className={cx(s.menuItem, o.value === value && s.menuItemOn)}
                onClick={() => { setOpen(false); if (o.value !== value) onPick(o.value); }}>
                {o.label}
              </button>
            </li>
          ))}
          {!options.length && empty && <li className={s.menuEmpty}>{empty}</li>}
        </ul>
      )}
    </div>
  );
}
