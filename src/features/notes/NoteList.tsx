/** Pane 2: search + note rows with arrow-key navigation. */
import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight, Copy, PanelLeftOpen, Pin, PinOff, Plus, Search, Trash2, X } from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { WarmTooltip } from "../../components/reactbits";
import type { Subject } from "../todos/subjects";
import { deleteNote, restoreNote, setNotePinned, type Folder, type NoteFilter, type NoteSummary } from "./repo";
import { moveToFolderItem } from "./folders";
import { useDropHint, useNoteDrag } from "./dnd";
import { motion } from "motion/react";
import { spring, useReduceMotion } from "../../lib/motion";
import { contextActions, copyText, separator, toast, type MenuItem } from "../../app/contextMenu";
import { highlight, relativeDate, snippet } from "./text";
import s from "./notes.module.css";

export function NoteList({ notes, subjects, folders, search, onSearch, selectedId, onSelect, onCreate, collapsed, onExpand, filter, onDelete, onTogglePin }: {
  notes: NoteSummary[];
  subjects: Subject[];
  folders: Folder[];
  search: string;
  onSearch: (q: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  collapsed: boolean;
  onExpand: () => void;
  filter: NoteFilter;
  /** Right-click Delete. Default: select a neighbour if needed, soft delete, undo toast. */
  onDelete?: (id: string) => void;
  /** Right-click Pin / Unpin. Default: write straight to the repo. */
  onTogglePin?: (id: string, pinned: boolean) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const subjectById = useMemo(() => new Map(subjects.map((x) => [x.id, x])), [subjects]);

  const heading =
    filter.kind === "all" ? "All notes" :
    filter.kind === "pinned" ? "Pinned" :
    filter.kind === "unfiled" ? "No subject" :
    filter.kind === "folder" ? folders.find((f) => f.id === filter.id)?.name ?? "Notes" :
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

  const rowMenu = (n: NoteSummary): MenuItem[] => [
    { label: "Open", icon: <ArrowUpRight />, onSelect: () => onSelect(n.id) },
    {
      label: n.pinned ? "Unpin" : "Pin to top", icon: n.pinned ? <PinOff /> : <Pin />,
      onSelect: () => (onTogglePin ? onTogglePin(n.id, !n.pinned) : setNotePinned(n.id, !n.pinned)),
    },
    { label: "Copy title", icon: <Copy />, disabled: !n.title, onSelect: () => copyText(n.title) },
    moveToFolderItem(n.id, n.title, n.folder_id, folders),
    separator,
    {
      label: "Delete", icon: <Trash2 />, danger: true,
      onSelect: async () => {
        if (onDelete) { onDelete(n.id); return; }
        if (n.id === selectedId) {
          const i = notes.findIndex((x) => x.id === n.id);
          const next = notes[i + 1] ?? notes[i - 1];
          if (next) onSelect(next.id);
        }
        await deleteNote(n.id);
        toast(`Deleted “${n.title || "Untitled"}”`, { undo: () => void restoreNote(n.id) });
      },
    },
  ];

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
            <DraggableRow
              key={n.id}
              note={n}
              selected={n.id === selectedId}
              onSelect={onSelect}
              menu={() => rowMenu(n)}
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
            </DraggableRow>
          );
        })}
      </div>
    </section>
  );
}

/** A note row that can be dragged onto a folder in the notebook tree. */
function DraggableRow({ note, selected, onSelect, menu, children }: {
  note: NoteSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  menu: () => MenuItem[];
  children: ReactNode;
}) {
  const { ref, listeners, isDragging } = useNoteDrag(note);
  const { dragging } = useDropHint();
  const reduce = useReduceMotion();
  // Rows glide when the list re-sorts (pin, edit bumps to top, delete). Off mid-drag (tree grows under the pointer).
  return (
    <motion.div
      layout={!dragging && !reduce ? "position" : false}
      transition={spring.snappy}
      ref={ref}
      {...listeners}
      id={`note-row-${note.id}`}
      data-id={note.id}
      role="option"
      aria-selected={selected}
      className={cx(s.row, selected && s.rowActive, isDragging && s.rowDragging)}
      onClick={() => onSelect(note.id)}
      {...contextActions(menu)}
    >
      {children}
    </motion.div>
  );
}
