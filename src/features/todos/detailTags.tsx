/** Tags row: chips with × (click a chip to recolor), an "Add tag" input with autocomplete; Enter creates via ensureTag. */
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { Chip, cx } from "../../components/ui";
import { chipStyle, COLOR_NAMES } from "../../lib/palette";
import { addTodoTag, setTodoTags, type Todo } from "./repo";
import { ensureTag, updateTag, type Tag } from "./subjects";
import type { TaskData } from "./useTaskData";
import s from "./DetailPanel.module.css";

export function DetailTags({ task, data }: { task: Todo; data: TaskData }) {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [hi, setHi] = useState(0);
  const [colorFor, setColorFor] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const tags = task.tag_ids.map((id) => data.tagById[id]).filter((t): t is Tag => !!t);
  const q = query.trim().replace(/^#/, "").toLowerCase();
  const suggestions = useMemo(
    () => data.tags.filter((t) => !task.tag_ids.includes(t.id) && (!q || t.name.toLowerCase().includes(q))).slice(0, 6),
    [data.tags, task.tag_ids, q]);
  const exact = data.tags.find((t) => t.name.toLowerCase() === q);
  const showCreate = !!q && !exact;
  const options = suggestions.length + (showCreate ? 1 : 0);
  useEffect(() => { setHi(0); }, [q]);

  // Close the color popover on outside click / Esc.
  useEffect(() => {
    if (!colorFor) return;
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setColorFor(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setColorFor(null); } };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey, true); };
  }, [colorFor]);

  const add = (tag: Tag) => {
    if (!task.tag_ids.includes(tag.id)) void addTodoTag(task.id, tag.id);
    setQuery("");
  };
  const remove = (id: string) => {
    if (colorFor === id) setColorFor(null);
    void setTodoTags(task.id, task.tag_ids.filter((x) => x !== id));
  };
  const busy = useRef(false);
  const create = async () => {
    const name = query.trim().replace(/^#/, "");
    if (!name || busy.current) return;
    busy.current = true;
    setQuery("");
    try {
      const palette = COLOR_NAMES.filter((c) => c !== "gray");
      const tag = await ensureTag(name, palette[data.tags.length % palette.length]);
      await addTodoTag(task.id, tag.id);
      setColorFor(tag.id);
    } catch (e) {
      console.error("Add tag failed", e);
    } finally {
      busy.current = false;
    }
  };

  const commit = () => {
    if (hi < suggestions.length) add(suggestions[hi]);
    else if (exact) add(exact);
    else void create();
  };

  const colorTag = colorFor ? data.tagById[colorFor] : null;

  return (
    <div className={s.tagsWrap} ref={wrapRef}>
      <div className={s.tagList}>
        {tags.map((t) => (
          <Chip key={t.id} color={t.color} className={cx(s.tagChip, colorFor === t.id && s.tagChipActive)}>
            <button type="button" className={s.tagName} title="Change color" aria-haspopup="dialog"
              onClick={() => setColorFor((c) => (c === t.id ? null : t.id))}>{t.name}</button>
            <button type="button" className={s.tagX} aria-label={`Remove tag ${t.name}`} onClick={() => remove(t.id)}><X size={11} /></button>
          </Chip>
        ))}
        <input ref={inputRef} className={s.tagInput} value={query} placeholder="Add tag" aria-label="Add tag"
          role="combobox" aria-expanded={focused && options > 0} aria-autocomplete="list"
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)} // options preventDefault on mousedown, so a click never blurs first
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            else if (e.key === "ArrowDown" && options) { e.preventDefault(); setHi((h) => (h + 1) % options); }
            else if (e.key === "ArrowUp" && options) { e.preventDefault(); setHi((h) => (h - 1 + options) % options); }
            else if (e.key === "Backspace" && !query && task.tag_ids.length) remove(task.tag_ids[task.tag_ids.length - 1]);
          }} />
      </div>

      {focused && options > 0 && (
        <ul className={s.menu} role="listbox" aria-label="Tag suggestions">
          {suggestions.map((t, i) => (
            <li key={t.id} role="option" aria-selected={hi === i}>
              <button type="button" className={cx(s.menuItem, hi === i && s.menuItemOn)}
                onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setHi(i)} onClick={() => add(t)}>
                <Chip color={t.color}>{t.name}</Chip>
              </button>
            </li>
          ))}
          {showCreate && (
            <li role="option" aria-selected={hi === suggestions.length}>
              <button type="button" className={cx(s.menuItem, hi === suggestions.length && s.menuItemOn)}
                onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setHi(suggestions.length)} onClick={() => void create()}>
                Create <b>“{query.trim().replace(/^#/, "")}”</b>
              </button>
            </li>
          )}
        </ul>
      )}

      {colorTag && (
        <div className={s.colorPop} role="dialog" aria-label={`Color for ${colorTag.name}`}>
          <span className={s.colorPopLabel}>{colorTag.name}</span>
          <div className={s.swatches}>
            {COLOR_NAMES.map((c) => (
              <button key={c} type="button" className={cx(s.swatch, colorTag.color === c && s.swatchOn)} style={chipStyle(c)}
                aria-label={c} aria-pressed={colorTag.color === c} title={c}
                onClick={() => { void updateTag(colorTag.id, { color: c }); setColorFor(null); inputRef.current?.focus(); }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
