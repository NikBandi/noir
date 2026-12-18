/**
 * Pane 1: a compact filter section (All, Pinned, subjects, Unfiled) above an Obsidian-style folder tree:
 * nested collapsible folders (chevron, icon, name, count), optionally the notes inside them, drag and
 * drop (see dnd.tsx), inline rename (double-click or F2) and right-click actions.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowUpRight, ChevronRight, FilePlus, FileText, Folder as FolderIcon, FolderOpen, FolderPlus, Inbox, ListTree,
  PanelLeftClose, Pencil, Pin, Trash2,
} from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { contextActions, separator, type MenuItem } from "../../app/contextMenu";
import type { Subject } from "../todos/subjects";
import type { Folder, NoteCounts, NoteFilter, NoteStub } from "./repo";
import { buildTree, moveToFolderItem, type FolderNode } from "./folders";
import { useDropHint, useFolderDnd, useNoteDrag, useRootDrop } from "./dnd";
import s from "./notes.module.css";

const same = (a: NoteFilter, b: NoteFilter) =>
  a.kind === b.kind && ((a.kind !== "subject" && a.kind !== "folder") || ((b.kind === "subject" || b.kind === "folder") && a.id === b.id));

export interface TreeActions {
  onOpenNote: (id: string) => void;
  onNewNote: (folderId: string | null) => void;
  onNewFolder: (parentId: string | null) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
  onDeleteNote: (id: string) => void;
}

export function NotebookPane({
  collapsed, subjects, counts, filter, onFilter, onToggle,
  folders, folderCounts, stubs, selectedNoteId, expanded, onExpand, showNotes, onShowNotes,
  renamingId, setRenamingId, actions,
}: {
  collapsed: boolean;
  subjects: Subject[];
  counts: NoteCounts;
  filter: NoteFilter;
  onFilter: (f: NoteFilter) => void;
  onToggle: () => void;
  folders: Folder[];
  folderCounts: Record<string, number>;
  stubs: NoteStub[];
  selectedNoteId: string | null;
  expanded: ReadonlySet<string>;
  onExpand: (id: string, open: boolean) => void;
  showNotes: boolean;
  onShowNotes: (v: boolean) => void;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  actions: TreeActions;
}) {
  const tree = useMemo(() => buildTree(folders), [folders]);
  const live = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const notesBy = useMemo(() => {
    const m = new Map<string | null, NoteStub[]>();
    for (const n of stubs) {
      const k = n.folder_id && live.has(n.folder_id) ? n.folder_id : null;
      const list = m.get(k);
      if (list) list.push(n); else m.set(k, [n]);
    }
    return m;
  }, [stubs, live]);
  /** Notes in a folder and everything under it, for the count. */
  const totals = useMemo(() => {
    const out: Record<string, number> = {};
    const walk = (n: FolderNode): number => (out[n.id] = (folderCounts[n.id] ?? 0) + n.children.reduce((a, c) => a + walk(c), 0));
    tree.forEach(walk);
    return out;
  }, [tree, folderCounts]);

  const selectedFolder = filter.kind === "folder" && live.has(filter.id) ? filter.id : null;
  const root = useRootDrop();
  const { hint } = useDropHint();

  const item = (f: NoteFilter, icon: ReactNode, label: string, count: number) => (
    <button
      key={f.kind === "subject" ? f.id : f.kind}
      type="button"
      className={cx(s.nbItem, same(f, filter) && s.nbActive)}
      aria-current={same(f, filter) ? "true" : undefined}
      onClick={() => onFilter(f)}
    >
      <span className={s.nbIcon}>{icon}</span>
      <span className={s.nbLabel}>{label}</span>
      <span className={s.nbCount}>{count || ""}</span>
    </button>
  );

  const ctx: RowCtx = {
    filter, onFilter, expanded, onExpand, showNotes, notesBy, totals, selectedNoteId, renamingId, setRenamingId, actions, folders,
  };

  return (
    <aside className={cx(s.notebooks, collapsed && s.notebooksCollapsed)} aria-hidden={collapsed || undefined} inert={collapsed || undefined}>
      <div className={s.nbInner}>
        <header className={s.nbHeader}>
          <span className={s.nbTitle}>Notes</span>
          <IconButton label="Collapse notebooks" size="sm" onClick={onToggle}><PanelLeftClose size={16} /></IconButton>
        </header>
        <div className={s.nbScroll}>
          <nav className={s.nbList} aria-label="Filters">
            {item({ kind: "all" }, <FileText size={15} />, "All notes", counts.all)}
            {item({ kind: "pinned" }, <Pin size={15} />, "Pinned", counts.pinned)}
            {subjects.map((sub) => item({ kind: "subject", id: sub.id }, <ColorDot color={sub.color} />, sub.name, counts.bySubject[sub.id] ?? 0))}
            {item({ kind: "unfiled" }, <Inbox size={15} />, "No subject", counts.unfiled)}
          </nav>

          <div className={s.treeHead}>
            <span className={s.treeHeadLabel}>Folders</span>
            <button type="button" className={cx(s.treeTool, showNotes && s.treeToolOn)} title={showNotes ? "Hide notes in tree" : "Show notes in tree"}
              aria-label="Show notes in tree" aria-pressed={showNotes} onClick={() => onShowNotes(!showNotes)}>
              <ListTree size={14} />
            </button>
            <button type="button" className={s.treeTool} title="New note in folder" aria-label="New note in folder"
              onClick={() => actions.onNewNote(selectedFolder)}>
              <FilePlus size={14} />
            </button>
            <button type="button" className={s.treeTool} title="New folder" aria-label="New folder"
              onClick={() => actions.onNewFolder(selectedFolder)}>
              <FolderPlus size={14} />
            </button>
          </div>
          <div
            ref={root.setNodeRef}
            className={cx(s.tree, hint?.target === "root" && s.treeDropRoot)}
            role="tree"
            aria-label="Folders"
            {...contextActions(() => [
              { label: "New folder", icon: <FolderPlus />, onSelect: () => actions.onNewFolder(null) },
              { label: "New note", icon: <FilePlus />, onSelect: () => actions.onNewNote(null) },
            ])}
          >
            {tree.map((n) => <FolderRow key={n.id} node={n} ctx={ctx} />)}
            {showNotes && (notesBy.get(null) ?? []).map((n) => <NoteRow key={n.id} note={n} depth={0} ctx={ctx} />)}
            {tree.length === 0 && (
              <button type="button" className={s.treeEmpty} onClick={() => actions.onNewFolder(null)}>
                <FolderPlus size={14} /> New folder
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}

interface RowCtx {
  filter: NoteFilter;
  onFilter: (f: NoteFilter) => void;
  expanded: ReadonlySet<string>;
  onExpand: (id: string, open: boolean) => void;
  showNotes: boolean;
  notesBy: Map<string | null, NoteStub[]>;
  totals: Record<string, number>;
  selectedNoteId: string | null;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  actions: TreeActions;
  folders: Folder[];
}

const INDENT = 14;

function FolderRow({ node, ctx }: { node: FolderNode; ctx: RowCtx }) {
  const open = ctx.expanded.has(node.id);
  const active = ctx.filter.kind === "folder" && ctx.filter.id === node.id;
  const renaming = ctx.renamingId === node.id;
  const notes = ctx.showNotes ? ctx.notesBy.get(node.id) ?? [] : [];
  const hasKids = node.children.length > 0 || notes.length > 0;
  const { ref, listeners, isDragging } = useFolderDnd(node);
  const { hint } = useDropHint();
  const zone = hint?.target === node.id ? hint.zone : null;

  const menu = (): MenuItem[] => [
    { label: "New note", icon: <FilePlus />, onSelect: () => ctx.actions.onNewNote(node.id) },
    { label: "New subfolder", icon: <FolderPlus />, onSelect: () => ctx.actions.onNewFolder(node.id) },
    separator,
    { label: "Rename", icon: <Pencil />, shortcut: "F2", onSelect: () => ctx.setRenamingId(node.id) },
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => ctx.actions.onDeleteFolder(node.id) },
  ];

  const onKey = (e: KeyboardEvent) => {
    if (renaming) return;
    if (e.key === "F2") { e.preventDefault(); ctx.setRenamingId(node.id); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ctx.onFilter({ kind: "folder", id: node.id }); }
    else if (e.key === "ArrowRight" && !open) { e.preventDefault(); ctx.onExpand(node.id, true); }
    else if (e.key === "ArrowLeft" && open) { e.preventDefault(); ctx.onExpand(node.id, false); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); stepFocus(e.currentTarget as HTMLElement, e.key === "ArrowDown" ? 1 : -1); }
  };

  return (
    <div role="treeitem" aria-expanded={hasKids ? open : undefined} aria-selected={active} aria-level={node.depth + 1}>
      <div
        ref={ref}
        {...listeners}
        data-tree-row
        tabIndex={0}
        className={cx(
          s.treeRow, active && s.treeRowActive, isDragging && s.treeRowDragging,
          zone === "inside" && s.dropInside, zone === "before" && s.dropBefore, zone === "after" && s.dropAfter,
        )}
        style={{ paddingLeft: 6 + node.depth * INDENT }}
        onClick={() => { ctx.onFilter({ kind: "folder", id: node.id }); if (!open) ctx.onExpand(node.id, true); }}
        onDoubleClick={(e) => { e.preventDefault(); ctx.setRenamingId(node.id); }}
        onKeyDown={onKey}
        {...contextActions(menu)}
      >
        <button
          type="button"
          tabIndex={-1}
          className={cx(s.chev, open && s.chevOpen, !hasKids && s.chevEmpty)}
          aria-label={open ? "Collapse folder" : "Expand folder"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); ctx.onExpand(node.id, !open); }}
        >
          <ChevronRight size={13} />
        </button>
        <span className={s.treeIcon}>{open && hasKids ? <FolderOpen size={14} /> : <FolderIcon size={14} />}</span>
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
            <button
              type="button"
              tabIndex={-1}
              className={s.treeAdd}
              title="New note in folder"
              aria-label={`New note in ${node.name}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); ctx.actions.onNewNote(node.id); }}
            >
              <FilePlus size={13} />
            </button>
          </>
        )}
      </div>
      {open && hasKids && (
        <div role="group" className={s.treeGroup} style={{ ["--guide" as string]: `${6 + node.depth * INDENT + 9}px` }}>
          {node.children.map((c) => <FolderRow key={c.id} node={c} ctx={ctx} />)}
          {notes.map((n) => <NoteRow key={n.id} note={n} depth={node.depth + 1} ctx={ctx} />)}
        </div>
      )}
    </div>
  );
}

function NoteRow({ note, depth, ctx }: { note: NoteStub; depth: number; ctx: RowCtx }) {
  const { ref, listeners, isDragging } = useNoteDrag(note, "tree-note");
  const active = note.id === ctx.selectedNoteId;
  const menu = (): MenuItem[] => [
    { label: "Open", icon: <ArrowUpRight />, onSelect: () => ctx.actions.onOpenNote(note.id) },
    moveToFolderItem(note.id, note.title, note.folder_id, ctx.folders),
    separator,
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => ctx.actions.onDeleteNote(note.id) },
  ];
  return (
    <div
      ref={ref}
      {...listeners}
      role="treeitem"
      aria-selected={active}
      aria-level={depth + 1}
      data-tree-row
      tabIndex={0}
      className={cx(s.treeRow, s.treeNote, active && s.treeRowActive, isDragging && s.treeRowDragging)}
      style={{ paddingLeft: 6 + depth * INDENT + 17 }}
      onClick={() => ctx.actions.onOpenNote(note.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); ctx.actions.onOpenNote(note.id); }
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); stepFocus(e.currentTarget, e.key === "ArrowDown" ? 1 : -1); }
      }}
      {...contextActions(menu)}
    >
      <span className={s.treeIcon}><FileText size={13} /></span>
      <span className={cx(s.treeName, !note.title && s.untitled)}>{note.title || "Untitled"}</span>
      {note.pinned && <Pin size={11} className={s.rowPin} aria-label="Pinned" />}
    </div>
  );
}

/** Up / Down between visible tree rows. */
function stepFocus(from: HTMLElement, dir: 1 | -1) {
  const tree = from.closest("[role=tree]");
  if (!tree) return;
  const rows = [...tree.querySelectorAll<HTMLElement>("[data-tree-row]")];
  rows[rows.indexOf(from) + dir]?.focus();
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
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
      aria-label="Folder name"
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
