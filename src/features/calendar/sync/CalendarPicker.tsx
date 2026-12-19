/** "Calendar" picker for new events: Noir, or any writable calendar of a connected account. */
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { ColorDot } from "../../../components/ui";
import { NOIR_CALENDAR } from "./engine";
import type { AccountRow, CalendarRow } from "./store";
import s from "../Calendar.module.css";

export interface CalendarChoice { id: string; name: string; color: string | null; group: string }

/**
 * Noir first, then each account's writable, shown calendars (primary first). Hidden calendars are left
 * out: an event created there would vanish at once. A default that points at one falls back to Noir
 * (the picker shows the first choice; CalendarPage's `placeFor` does the same).
 */
export function calendarChoices(accounts: AccountRow[], calendars: CalendarRow[]): CalendarChoice[] {
  const out: CalendarChoice[] = [{ id: NOIR_CALENDAR, name: "Noir", color: null, group: "" }];
  for (const a of accounts) {
    for (const c of calendars) {
      if (c.account_id === a.id && c.can_write && c.visible) out.push({ id: c.id, name: c.name, color: c.color, group: a.email || a.display_name });
    }
  }
  return out;
}

export function CalendarPicker({ choices, value, onChange, label = "Calendar" }: {
  choices: CalendarChoice[]; value: string; onChange: (id: string) => void; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cur = choices.find((c) => c.id === value) ?? choices[0];
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open]);
  const pick = (id: string) => { onChange(id); setOpen(false); };
  let lastGroup = "";
  return (
    <div ref={ref} className={s.picker}>
      <button type="button" className={s.pickerBtn} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${cur?.name ?? "Noir"}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } }}>
        {cur?.color ? <ColorDot color={cur.color} /> : <span className={s.noirDot} />}
        <span className={s.ellipsis}>{cur?.name ?? "Noir"}</span>
        {cur?.group && <span className={s.pickerGroupHint}>{cur.group}</span>}
        <ChevronDown size={14} className={s.pickerChevron} />
      </button>
      {open && (
        <ul className={s.pickerList} role="listbox" aria-label={label}>
          {choices.map((c) => {
            const header = c.group && c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <li key={c.id} role="option" aria-selected={c.id === value}>
                {header && <div className={s.pickerGroup}>{header}</div>}
                <button type="button" className={s.pickerOpt} onClick={() => pick(c.id)}>
                  {c.color ? <ColorDot color={c.color} /> : <span className={s.noirDot} />}
                  <span className={s.ellipsis}>{c.name}</span>
                  {c.id === value && <Check size={14} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
