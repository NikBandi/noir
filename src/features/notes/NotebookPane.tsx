/**
 * The navigation pane (left of the editor), drill-down style. The main view is the filters (All notes, Pinned,
 * subjects, No subject), then the root level of the folder tree (root folders, then notes in no folder), then
 * "Recently deleted". Opening a folder, a filter, or the trash replaces the pane with that level, with a back
 * button (Backspace / Esc / Alt+Left also go back). Typing in the search box replaces it with results.
 *
 * Folder levels list subfolders first, then notes (pinned first, then title A-Z). Filter and search lists are
 * by recency. Drag notes / folders onto a folder row, onto the back button (move up a level), or onto a
 * level's empty space.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft, ChevronRight, ExternalLink, FilePlus, FileText, Folder as FolderIcon, FolderPlus, Inbox, PanelLeftClose,
  Pencil, Pin, PinOff, Search, Trash2, X,
} from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { contextActions, separator, type MenuItem } from "../../app/contextMenu";
import { fade, spring, useReduceMotion } from "../../lib/motion";
import type { Subject } from "../todos/subjects";
import type { Folder, NoteCounts, NoteFilter, NoteSummary, TrashItem } from "./repo";
import { buildTree, folderPath, moveToFolderItem, type FolderNode } from "./folders";
import { useDropHint, useFolderDnd, useNoteDrag, useWholeDrop } from "./dnd";
import { highlight, relativeDate, snippet } from "./text";
import { TrashRows } from "./Trash";
import s from "./notes.module.css";

export type PaneView =
  | { kind: "main" }
  | { kind: "folder"; id: string }
  | { kind: "filter"; filter: NoteFilter }
  | { kind: "trash" };

export interface TreeActions {
  onNewNote: (folderId: string | null) => void;
  onNewFolder: (parentId: string | null) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
  onOpenNote: (id: string) => void;
  onRenameNote: (id: string, title: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onDeleteNote: (id: string) => void;
}

export interface TrashProps {
  items: TrashItem[];
  selectedId: string | null;
  onSelect: (item: TrashItem) => void;
  onRestore: (item: TrashItem) => void;
  onPurge: (item: TrashItem) => void;
  onEmpty: () => void;
}

/** Pinned first, then title A-Z (untitled last). */
const byPinTitle = (a: NoteSummary, b: NoteSummary) =>
  Number(b.pinned) - Number(a.pinned) || Number(!a.title.trim()) - Number(!b.title.trim())
  || a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });

export function NotebookPane({
  collapsed, onToggle, subjects, counts, view, onView, search, onSearch, notes, folders, folderCounts, openNoteId,
  renamingId, setRenamingId, actions, trash,
}: {
  collapsed: boolean;
  onToggle: () => void;
  subjects: Subject[];
  counts: NoteCounts;
  view: PaneView;
  onView: (v: PaneView) => void;
  search: string;
  onSearch: (q: string) => void;
  /** Summaries (snippet-sized text, no bodies): all notes, or the active filter's notes / search results. */
  notes: NoteSummary[];
  folders: Folder[];
  folderCounts: Record<string, number>;
  openNoteId: string | null;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  actions: TreeActions;
  trash: TrashProps;
}) {
  const reduce = useReduceMotion();
  const searchRef = useRef<HTMLInputElement>(null);
  const tree = useMemo(() => buildTree(folders), [folders]);
  const nodeById = useMemo(() => {
    const m = new Map<string, FolderNode>();
    const walk = (n: FolderNode) => { m.set(n.id, n); n.children.forEach(walk); };
    tree.forEach(walk);
    return m;
  }, [tree]);
  /** Notes in a folder and everything under it, for the count. */
  const totals = useMemo(() => {
    const out: Record<string, number> = {};
    const walk = (n: FolderNode): number => (out[n.id] = (folderCounts[n.id] ?? 0) + n.children.reduce((a, c) => a + walk(c), 0));
    tree.forEach(walk);
    return out;
  }, [tree, folderCounts]);
  /** Direct notes per folder id ("" = root; notes whose folder is gone count as root). */
  const notesIn = useMemo(() => {
    const out = new Map<string, NoteSummary[]>();
    for (const n of notes) {
      const k = n.folder_id && nodeById.has(n.folder_id) ? n.folder_id : "";
      const arr = out.get(k);
      if (arr) arr.push(n); else out.set(k, [n]);
    }
    out.forEach((arr) => arr.sort(byPinTitle));
    return out;
  }, [notes, nodeById]);

  const searching = !!search.trim();
  const subjectById = useMemo(() => new Map(subjects.map((x) => [x.id, x])), [subjects]);
  const filterLabel = (f: NoteFilter) =>
    f.kind === "all" ? "All notes" : f.kind === "pinned" ? "Pinned" : f.kind === "unfiled" ? "No subject" : subjectById.get(f.id)?.name ?? "Subject";

  const crumbs = view.kind === "folder" ? folderPath(folders, view.id) : [];
  const parentView = (): PaneView => {
    if (view.kind !== "folder") return { kind: "main" };
    const parent = crumbs[crumbs.length - 2];
    return parent ? { kind: "folder", id: parent.id } : { kind: "main" };
  };
  const back = () => { if (view.kind !== "main") onView(parentView()); };

  // Direction of the slide: deeper levels come in from the right.
  const depth = view.kind === "main" ? 0 : view.kind === "folder" ? crumbs.length : 1;
  const prevDepth = useRef(depth);
  const dir = depth >= prevDepth.current ? 1 : -1;
  useEffect(() => { prevDepth.current = depth; }, [depth]);

  // Keep the open note's row in view.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openNoteId || collapsed) return;
    const id = requestAnimationFrame(() => {
      bodyRef.current?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(openNoteId)}"]`)?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [openNoteId, collapsed, view, notes]);

  const ctx: RowCtx = { openNoteId, renamingId, setRenamingId, actions, folders, totals, onView, search };

  const onPaneKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
    if (searching && e.key === "Escape") { e.preventDefault(); onSearch(""); return; }
    if (view.kind === "main") return;
    if (e.key === "Backspace" || e.key === "Escape" || (e.altKey && e.key === "ArrowLeft")) { e.preventDefault(); back(); }
  };

  const viewKey = searching ? "search"
    : view.kind === "folder" ? `folder:${view.id}`
    : view.kind === "filter" ? `filter:${view.filter.kind}:${view.filter.kind === "subject" ? view.filter.id : ""}`
    : view.kind;

  let content: ReactNode;
  if (searching) {
    content = (
      <>
        <div className={s.levelHead}><span className={s.levelTitle}>{notes.length ? `${notes.length} result${notes.length === 1 ? "" : "s"}` : "Results"}</span></div>
        <div className={s.paneRows}>
          {notes.length === 0 && <div className={s.rowsEmpty}>No notes match “{search.trim()}”</div>}
          {notes.map((n) => <NoteRow key={n.id} note={n} ctx={ctx} />)}
        </div>
      </>
    );
  } else if (view.kind === "main") {
    const rootNotes = notesIn.get("") ?? [];
    const filterItem = (f: NoteFilter, icon: ReactNode, count: number) => (
      <button
        key={f.kind === "subject" ? f.id : f.kind}
        type="button"
        data-tree-row
        className={s.nbItem}
        onClick={() => onView({ kind: "filter", filter: f })}
        onKeyDown={rowArrows}
      >
        <span className={s.nbIcon}>{icon}</span>
        <span className={s.nbLabel}>{filterLabel(f)}</span>
        <span className={s.nbCount}>{count || ""}</span>
      </button>
    );
    content = (
      <>
        <nav className={s.nbList} aria-label="Filters">
          {filterItem({ kind: "all" }, <FileText size={15} />, counts.all)}
          {filterItem({ kind: "pinned" }, <Pin size={15} />, counts.pinned)}
          {subjects.map((sub) => filterItem({ kind: "subject", id: sub.id }, <ColorDot color={sub.color} />, counts.bySubject[sub.id] ?? 0))}
          {filterItem({ kind: "unfiled" }, <Inbox size={15} />, counts.unfiled)}
        </nav>
        <div className={s.treeHead}>
          <span className={s.treeHeadLabel}>Folders</span>
          <LevelTools folderId={null} actions={actions} />
        </div>
        <Level folderId={null} ctx={ctx}>
          {tree.map((n) => <FolderRow key={n.id} node={n} ctx={ctx} />)}
          {tree.length > 0 && rootNotes.length > 0 && <div className={s.treeDivider} role="none" />}
          {rootNotes.map((n) => <NoteRow key={n.id} note={n} ctx={ctx} compact />)}
          {tree.length === 0 && rootNotes.length === 0 && (
            <button type="button" className={s.treeEmpty} onClick={() => actions.onNewFolder(null)}>
              <FolderPlus size={14} /> New folder
            </button>
          )}
        </Level>
        <div className={s.nbList}>
          <button type="button" data-tree-row className={s.nbItem} onClick={() => onView({ kind: "trash" })} onKeyDown={rowArrows}>
            <span className={s.nbIcon}><Trash2 size={15} /></span>
            <span className={s.nbLabel}>Recently deleted</span>
            <span className={s.nbCount}>{trash.items.length || ""}</span>
          </button>
        </div>
      </>
    );
  } else if (view.kind === "folder") {
    const node = nodeById.get(view.id);
    const kids = notesIn.get(view.id) ?? [];
    content = (
      <>
        <LevelHeader title={node?.name ?? "Folder"} onBack={back} backTo={crumbs.length > 1 ? crumbs[crumbs.length - 2].name : "Notes"}
          dropFolderId={crumbs[crumbs.length - 2]?.id ?? null}>
          <LevelTools folderId={view.id} actions={actions} />
        </LevelHeader>
        {crumbs.length > 1 && (
          <nav className={s.paneCrumbs} aria-label="Folder path">
            <button type="button" className={s.crumb} onClick={() => onView({ kind: "main" })}>Notes</button>
            {crumbs.map((f, i) => (
              <span key={f.id} className={s.crumbSeg}>
                <ChevronRight size={11} className={s.crumbSep} aria-hidden />
                {i === crumbs.length - 1
                  ? <span className={cx(s.crumb, s.crumbCurrent)} aria-current="location">{f.name}</span>
                  : <button type="button" className={s.crumb} onClick={() => onView({ kind: "folder", id: f.id })}>{f.name}</button>}
              </span>
            ))}
          </nav>
        )}
        <Level folderId={view.id} ctx={ctx}>
          {node?.children.map((c) => <FolderRow key={c.id} node={c} ctx={ctx} />)}
          {!!node?.children.length && kids.length > 0 && <div className={s.treeDivider} role="none" />}
          {kids.map((n) => <NoteRow key={n.id} note={n} ctx={ctx} />)}
          {!node?.children.length && kids.length === 0 && (
            <div className={s.rowsEmpty}>
              <FolderIcon size={20} className={s.emptyIcon} />
              <div>This folder is empty</div>
              <button type="button" className={s.emptyAction} onClick={() => actions.onNewNote(view.id)}><FilePlus size={14} /> New note here</button>
            </div>
          )}
        </Level>
      </>
    );
  } else if (view.kind === "filter") {
    const f = view.filter;
    content = (
      <>
        <LevelHeader title={filterLabel(f)} onBack={back} backTo="Notes"
          icon={f.kind === "subject" ? <ColorDot color={subjectById.get(f.id)?.color ?? "var(--muted)"} /> : undefined}>
          <button type="button" className={s.treeTool} title="New note" aria-label="New note" onClick={() => actions.onNewNote(null)}>
            <FilePlus size={14} />
          </button>
        </LevelHeader>
        <div className={s.paneRows}>
          {notes.length === 0 && <div className={s.rowsEmpty}>{f.kind === "all" ? "Nothing here yet" : `No ${filterLabel(f)} notes`}</div>}
          {notes.map((n) => <NoteRow key={n.id} note={n} ctx={ctx} />)}
        </div>
      </>
    );
  } else {
    content = (
      <>
        <LevelHeader title="Recently deleted" onBack={back} backTo="Notes">
          {trash.items.length > 0 && (
            <button type="button" className={s.treeTool} title="Empty Recently deleted" aria-label="Empty Recently deleted" onClick={trash.onEmpty}>
              <Trash2 size={14} />
            </button>
          )}
        </LevelHeader>
        <TrashRows items={trash.items} selectedId={trash.selectedId} onSelect={trash.onSelect} onRestore={trash.onRestore} onPurge={trash.onPurge} />
      </>
    );
  }

  return (
    <aside className={cx(s.notebooks, collapsed && s.notebooksCollapsed)} aria-hidden={collapsed || undefined} inert={collapsed || undefined}>
      <div className={s.nbInner} onKeyDown={onPaneKey}>
        <header className={s.nbHeader}>
          <span className={s.nbTitle}>Notes</span>
          <IconButton label="Collapse sidebar" size="sm" onClick={onToggle}><PanelLeftClose size={16} /></IconButton>
        </header>
        <div className={s.searchBox}>
          <Search size={14} className={s.searchIcon} />
          <input
            ref={searchRef}
            className={s.searchInput}
            placeholder="Search notes"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && search) { e.preventDefault(); e.stopPropagation(); onSearch(""); } }}
            aria-label="Search notes"
          />
          {search && (
            <button type="button" className={s.searchClear} aria-label="Clear search" onClick={() => { onSearch(""); searchRef.current?.focus(); }}>
              <X size={13} />
            </button>
          )}
        </div>
        <div ref={bodyRef} className={s.paneBody}>
          <AnimatePresence initial={false} mode="popLayout" custom={dir}>
            <motion.div
              key={viewKey}
              className={s.paneView}
              data-pane-view
              custom={dir}
              variants={{
                enter: (d: number) => (reduce ? { opacity: 0 } : { opacity: 0, x: 8 * d }),
                show: { opacity: 1, x: 0 },
                exit: (d: number) => (reduce ? { opacity: 0 } : { opacity: 0, x: -8 * d }),
              }}
              initial="enter"
              animate="show"
              exit="exit"
              transition={reduce ? fade : spring.snappy}
            >
              {content}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </aside>
  );
}

interface RowCtx {
  openNoteId: string | null;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  actions: TreeActions;
  folders: Folder[];
  totals: Record<string, number>;
  onView: (v: PaneView) => void;
  search: string;
}

/** Up / Down between the pane's focusable rows. */
function rowArrows(e: KeyboardEvent) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const from = e.currentTarget as HTMLElement;
  const scope = from.closest("[data-pane-view]");
  if (!scope) return;
  const rows = [...scope.querySelectorAll<HTMLElement>("[data-tree-row]")];
  rows[rows.indexOf(from) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
}

function LevelTools({ folderId, actions }: { folderId: string | null; actions: TreeActions }) {
  return (
    <>
      <button type="button" className={s.treeTool} title={folderId ? "New note in this folder" : "New note"} aria-label="New note"
        onClick={() => actions.onNewNote(folderId)}>
        <FilePlus size={14} />
      </button>
      <button type="button" className={s.treeTool} title={folderId ? "New subfolder" : "New folder"} aria-label="New folder"
        onClick={() => actions.onNewFolder(folderId)}>
        <FolderPlus size={14} />
      </button>
    </>
  );
}

/** Back button + level title. In a folder, the back button is also a drop target: "move up a level". */
function LevelHeader({ title, onBack, backTo, icon, dropFolderId, children }: {
  title: string;
  onBack: () => void;
  backTo: string;
  icon?: ReactNode;
  /** Set (string or null for the root) when dropping on Back should move the item there. */
  dropFolderId?: string | null;
  children?: ReactNode;
}) {
  const droppable = dropFolderId !== undefined;
  const drop = useWholeDrop("root-back", dropFolderId ?? null, !droppable);
  const { hint, dragging } = useDropHint();
  const hot = droppable && !!dragging && hint?.target === (dropFolderId ?? "root") && drop.isOver;
  return (
    <div className={s.levelHead}>
      <button
        ref={drop.setNodeRef}
        type="button"
        className={cx(s.backBtn, droppable && dragging && s.backReady, hot && s.backHot)}
        onClick={onBack}
        aria-label={`Back to ${backTo}`}
        title={dragging && droppable ? `Drop to move to ${backTo}` : `Back to ${backTo} (Backspace)`}
      >
        <ArrowLeft size={15} />
      </button>
      {icon && <span className={s.levelIcon}>{icon}</span>}
      <h2 className={s.levelTitle} title={title}>{title}</h2>
      {children}
    </div>
  );
}

/** A folder level's row area: its empty space is a drop target for "into this level". */
function Level({ folderId, ctx, children }: { folderId: string | null; ctx: RowCtx; children: ReactNode }) {
  const drop = useWholeDrop(`root-level:${folderId ?? ""}`, folderId);
  const { hint, dragging } = useDropHint();
  const hot = !!dragging && drop.isOver && hint?.target === (folderId ?? "root");
  return (
    <div
      ref={drop.setNodeRef}
      className={cx(s.tree, hot && s.treeDropRoot)}
      role="tree"
      aria-label={folderId ? "Folder contents" : "Folders"}
      {...contextActions(() => [
        { label: folderId ? "New subfolder" : "New folder", icon: <FolderPlus />, onSelect: () => ctx.actions.onNewFolder(folderId) },
        { label: "New note", icon: <FilePlus />, onSelect: () => ctx.actions.onNewNote(folderId) },
      ])}
    >
      {children}
    </div>
  );
}

function FolderRow({ node, ctx }: { node: FolderNode; ctx: RowCtx }) {
  const renaming = ctx.renamingId === node.id;
  const { ref, listeners, isDragging } = useFolderDnd(node);
  const { hint } = useDropHint();
  const zone = hint?.target === node.id ? hint.zone : null;
  const openIt = () => ctx.onView({ kind: "folder", id: node.id });
  const rename = () => ctx.setRenamingId(node.id);

  const menu = (): MenuItem[] => [
    { label: "Open", icon: <FolderIcon />, onSelect: openIt },
    { label: "New note here", icon: <FilePlus />, onSelect: () => ctx.actions.onNewNote(node.id) },
    { label: "New subfolder", icon: <FolderPlus />, onSelect: () => ctx.actions.onNewFolder(node.id) },
    separator,
    { label: "Rename", icon: <Pencil />, shortcut: "F2", onSelect: rename },
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => ctx.actions.onDeleteFolder(node.id) },
  ];

  const onKey = (e: KeyboardEvent) => {
    if (renaming) return;
    if (e.key === "F2") { e.preventDefault(); rename(); }
    else if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") { e.preventDefault(); openIt(); }
    else rowArrows(e);
  };

  return (
    <div role="treeitem" aria-expanded={false}>
      <div
        ref={ref}
        {...listeners}
        data-tree-row
        tabIndex={0}
        className={cx(
          s.treeRow, isDragging && s.treeRowDragging,
          zone === "inside" && s.dropInside, zone === "before" && s.dropBefore, zone === "after" && s.dropAfter,
        )}
        onClick={() => { if (!renaming) openIt(); }}
        onKeyDown={onKey}
        {...contextActions(menu)}
      >
        <span className={s.treeIcon}><FolderIcon size={14} /></span>
        {renaming ? (
          <RenameInput
            initial={node.name}
            onDone={(name) => { ctx.setRenamingId(null); if (name !== null && name !== node.name) ctx.actions.onRenameFolder(node.id, name); }}
          />
        ) : (
          <span className={s.treeName} title={node.name}>{node.name}</span>
        )}
        {!renaming && (
          <>
            <span className={s.treeCount}>{ctx.totals[node.id] || ""}</span>
            <ChevronRight size={13} className={s.treeChevron} aria-hidden />
          </>
        )}
      </div>
    </div>
  );
}

/** A note: title, one line of text, relative time. `compact` (root of the main view) drops the snippet. */
function NoteRow({ note, ctx, compact }: { note: NoteSummary; ctx: RowCtx; compact?: boolean }) {
  const active = ctx.openNoteId === note.id;
  const renaming = ctx.renamingId === note.id;
  const { ref, listeners, isDragging } = useNoteDrag(note, "pane");
  const title = note.title.trim();
  const body = compact ? "" : snippet(note.plain_text, ctx.search);
  const openIt = () => ctx.actions.onOpenNote(note.id);
  const rename = () => ctx.setRenamingId(note.id);

  const menu = (): MenuItem[] => [
    { label: "Open", icon: <ExternalLink />, onSelect: openIt },
    { label: "Rename", icon: <Pencil />, shortcut: "F2", onSelect: rename },
    { label: note.pinned ? "Unpin" : "Pin", icon: note.pinned ? <PinOff /> : <Pin />, onSelect: () => ctx.actions.onTogglePin(note.id, !note.pinned) },
    moveToFolderItem(note.id, note.title, note.folder_id, ctx.folders),
    separator,
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => ctx.actions.onDeleteNote(note.id) },
  ];

  const onKey = (e: KeyboardEvent) => {
    if (renaming) return;
    if (e.key === "F2") { e.preventDefault(); rename(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openIt(); }
    else if (e.key === "Delete") { e.preventDefault(); ctx.actions.onDeleteNote(note.id); }
    else rowArrows(e);
  };

  return (
    <div
      ref={ref}
      {...listeners}
      role="treeitem"
      aria-selected={active}
      data-tree-row
      data-note-id={note.id}
      tabIndex={0}
      className={cx(s.noteRow, compact && s.noteRowCompact, active && s.noteRowActive, isDragging && s.treeRowDragging)}
      onClick={(e) => { if (e.detail < 2 && !renaming) openIt(); }}
      onDoubleClick={(e) => { e.preventDefault(); rename(); }}
      onKeyDown={onKey}
      {...contextActions(menu)}
    >
      <div className={s.noteRowTop}>
        <span className={s.treeIcon}><FileText size={14} /></span>
        {renaming ? (
          <RenameInput
            initial={note.title}
            label="Note title"
            onDone={(name) => { ctx.setRenamingId(null); if (name !== null && name !== note.title) ctx.actions.onRenameNote(note.id, name); }}
          />
        ) : (
          <span className={cx(s.treeName, !title && s.treeUntitled)} title={title || undefined}>
            {title ? highlight(title, ctx.search, s.mark) : "Untitled"}
          </span>
        )}
        {!renaming && note.pinned && <Pin size={11} className={s.treePin} aria-label="Pinned" />}
        {!renaming && <span className={s.noteTime}>{relativeDate(note.updated_at)}</span>}
      </div>
      {body && <div className={s.noteSnippet}>{highlight(body, ctx.search, s.mark)}</div>}
    </div>
  );
}

function RenameInput({ initial, onDone, label = "Folder name" }: { initial: string; onDone: (name: string | null) => void; label?: string }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name === null ? null : name.trim() || null);
  };
  return (
    <input
      ref={ref}
      className={s.treeRename}
      value={v}
      aria-label={label}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); finish(v); }
        else if (e.key === "Escape") { e.preventDefault(); finish(null); }
      }}
      onBlur={() => finish(v)}
    />
  );
}
