/** Kanban 7-style tag filter: `#tag n` chips; click to toggle one or more (a task matches any selected tag). */
import { forwardRef } from "react";
import { X } from "lucide-react";
import { Chip, cx } from "../../components/ui";
import type { Tag } from "./subjects";
import s from "./TodosPage.module.css";

export interface TagFilterBarProps {
  tags: Tag[];
  /** Active tasks per tag id (after the subject filter). */
  counts: Record<string, number>;
  selected: string[];
  onChange: (ids: string[]) => void;
}

export const TagFilterBar = forwardRef<HTMLDivElement, TagFilterBarProps>(({ tags, counts, selected, onChange }, ref) => {
  const visible = tags.filter((t) => (counts[t.id] ?? 0) > 0 || selected.includes(t.id));
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div ref={ref} className={s.tagBar} role="group" aria-label="Filter by tag">
      {visible.length === 0 && <span className={s.tagEmpty}>No tags yet · type #tag when adding a task</span>}
      {visible.map((t) => {
        const on = selected.includes(t.id);
        return (
          <button key={t.id} type="button" className={cx(s.tagBtn, on && s.tagOn)} aria-pressed={on} onClick={() => toggle(t.id)}>
            <Chip color={t.color}>#{t.name}<span className={s.tagCount}>{counts[t.id] ?? 0}</span></Chip>
          </button>
        );
      })}
      {selected.length > 0 && (
        <button type="button" className={s.tagClear} onClick={() => onChange([])}><X size={12} />Clear</button>
      )}
    </div>
  );
});
TagFilterBar.displayName = "TagFilterBar";
