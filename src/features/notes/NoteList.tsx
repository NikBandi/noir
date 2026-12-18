/** Pane 2: search + note rows with arrow-key navigation. */
import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { PanelLeftOpen, Pin, Plus, Search, X } from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { WarmTooltip } from "../../components/reactbits";
import type { Subject } from "../todos/subjects";
import type { NoteFilter, NoteSummary } from "./repo";
import { highlight, relativeDate, snippet } from "./text";
import s from "./notes.module.css";

export function NoteList({ notes, subjects, search, onSearch, selectedId, onSelect, onCreate, collapsed, onExpand, filter }: {
  notes: NoteSummary[];
  subjects: Subject[];
  search: string;
  onSearch: (q: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  collapsed: boolean;
  onExpand: () => void;
  filter: NoteFilter;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const subjectById = useMemo(() => new Map(subjects.map((x) => [x.id, x])), [subjects]);

  const heading =
    filter.kind === "all" ? "All notes" :
    filter.kind === "pinned" ? "Pinned" :
    filter.kind === "unfiled" ? "Unfiled" :
    subjectById.get(filter.id)?.name ?? "Notes";

  // Keep the selected row in view.
  useEffect(() => {
    if (!selectedId) return;
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId, notes]);

  const move = (delta: number) => {
    if (!notes.length) return;
    const i = notes.findIndex((n) => n.id === selectedId);
    const next = i < 0 ? (delta > 0 ? 0 : notes.length - 1) : Math.max(0, Math.min(notes.length - 1, i + delta));
    onSelect(notes[next].id);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); listRef.current?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); listRef.current?.focus(); }
    else if (e.key === "Home" && e.currentTarget === listRef.current) { e.preventDefault(); if (notes[0]) onSelect(notes[0].id); }
    else if (e.key === "End" && e.currentTarget === listRef.current) { e.preventDefault(); const l = notes[notes.length - 1]; if (l) onSelect(l.id); }
    else if (e.key === "Enter" && e.currentTarget === listRef.current) {
      e.preventDefault();
      document.querySelector<HTMLElement>("[data-note-editor] .ProseMirror")?.focus();
    }
  };

  return (
    <section className={s.listPane}>
      <header className={s.listHeader}>
        {collapsed && <IconButton label="Show notebooks" size="sm" onClick={onExpand}><PanelLeftOpen size={16} /></IconButton>}
        <h2 className={s.listTitle}>{heading}</h2>
        <WarmTooltip content="New note" shortcut="Ctrl+N" side="bottom">
          <button type="button" className={s.newBtn} onClick={onCreate} aria-label="New note">
            <Plus size={15} /> <span>New</span>
          </button>
        </WarmTooltip>
      </header>
      <div className={s.searchBox}>
        <Search size={14} className={s.searchIcon} />
        <input
          ref={searchRef}
          className={s.searchInput}
          placeholder="Search notes"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && search) { e.preventDefault(); onSearch(""); }
            else onKey(e);
          }}
          aria-label="Search notes"
        />
        {search && (
          <button type="button" className={s.searchClear} aria-label="Clear search" onClick={() => { onSearch(""); searchRef.current?.focus(); }}>
            <X size={13} />
          </button>
        )}
      </div>
      <div
        ref={listRef}
        className={s.rows}
        role="listbox"
        aria-label="Notes"
        tabIndex={0}
        aria-activedescendant={selectedId ? `note-row-${selectedId}` : undefined}
        onKeyDown={onKey}
      >
        {notes.length === 0 && (
          <div className={s.rowsEmpty}>{search ? `No notes match “${search}”` : "Nothing here yet"}</div>
        )}
        {notes.map((n) => {
          const sub = n.subject_id ? subjectById.get(n.subject_id) : undefined;
          const body = snippet(n.plain_text, search);
          return (
            <div
              key={n.id}
              id={`note-row-${n.id}`}
              data-id={n.id}
              role="option"
              aria-selected={n.id === selectedId}
              className={cx(s.row, n.id === selectedId && s.rowActive)}
              onClick={() => onSelect(n.id)}
            >
              <div className={s.rowTop}>
                <span className={cx(s.rowTitle, !n.title && s.untitled)}>
                  {n.title ? highlight(n.title, search, s.mark) : "Untitled"}
                </span>
                {n.pinned && <Pin size={12} className={s.rowPin} aria-label="Pinned" />}
              </div>
              <div className={s.rowSnippet}>{body ? highlight(body, search, s.mark) : <span className={s.untitled}>No content</span>}</div>
              <div className={s.rowMeta}>
                <span>{relativeDate(n.updated_at)}</span>
                {sub && <span className={s.rowSubject}><ColorDot color={sub.color} />{sub.name}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
