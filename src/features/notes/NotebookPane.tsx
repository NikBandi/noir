/**
 * Pane 1: view filters (All, Pinned, subjects, No subject) above an Obsidian-style folder tree. The tree
 * holds folders only (with recursive note counts); notes live in the middle list, so the tree stays a
 * calm "where am I" map instead of a second, competing note list.
 *
 * Selecting a folder narrows the list; the folder combines with the view filter (subject AND folder).
 * Getting out: click the selected folder again, click "All notes", press Esc in the tree, or click the
 * tree's empty space. Drag notes onto a folder to file them, or onto "All notes" / empty tree space to
 * take them out of their folder. "Recently deleted" sits at the bottom.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import {
  ChevronRight, FilePlus, FileText, Folder as FolderIcon, FolderOpen, FolderPlus, Inbox, PanelLeftClose, Pencil, Pin, Trash2,
} from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import { contextActions, separator, type MenuItem } from "../../app/contextMenu";
import type { Subject } from "../todos/subjects";
import type { Folder, NoteCounts, NoteFilter } from "./repo";
import { buildTree, type FolderNode } from "./folders";
import { useDropHint, useFolderDnd, useRootDrop } from "./dnd";
import s from "./notes.module.css";

const same = (a: NoteFilter, b: NoteFilter) =>
  a.kind === b.kind && (a.kind !== "subject" || (b.kind === "subject" && a.id === b.id));

export interface TreeActions {
  onNewNote: (folderId: string | null) => void;
  onNewFolder: (parentId: string | null) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
}

export function NotebookPane({
  collapsed, subjects, counts, filter, onFilter, folderId, onFolder, trashOpen, trashCount, onTrash, onToggle,
  folders, folderCounts, expanded, onExpand, renamingId, setRenamingId, actions,
}: {
  collapsed: boolean;
  subjects: Subject[];
  counts: NoteCounts;
  filter: NoteFilter;
  onFilter: (f: NoteFilter) => void;
  /** The selected folder (null = not narrowed by folder). */
  folderId: string | null;
  onFolder: (id: string | null) => void;
  trashOpen: boolean;
  trashCount: number;
  onTrash: () => void;
  onToggle: () => void;
  folders: Folder[];
  folderCounts: Record<string, number>;
  expanded: ReadonlySet<string>;
  onExpand: (id: string, open: boolean) => void;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  actions: TreeActions;
}) {
  const tree = useMemo(() => buildTree(folders), [folders]);
  /** Notes in a folder and everything under it, for the count. */
  const totals = useMemo(() => {
    const out: Record<string, number> = {};
    const walk = (n: FolderNode): number => (out[n.id] = (folderCounts[n.id] ?? 0) + n.children.reduce((a, c) => a + walk(c), 0));
    tree.forEach(walk);
    return out;
  }, [tree, folderCounts]);

  const root = useRootDrop("root");
  const allDrop = useRootDrop("root-all");
  const { hint, dragging } = useDropHint();
  const rootHot = hint?.target === "root";
  /** A filed note is being dragged: show where "out of folder" is. */
  const unfileReady = dragging?.type === "note" && !!dragging.folderId;

  const item = (f: NoteFilter, icon: ReactNode, label: string, count: number) => {
    const isAll = f.kind === "all";
    const active = !trashOpen && (isAll ? filter.kind === "all" && !folderId : same(f, filter));
    return (
      <button
        key={f.kind === "subject" ? f.id : f.kind}
        ref={isAll ? allDrop.setNodeRef : undefined}
        type="button"
        className={cx(s.nbItem, active && s.nbActive, isAll && unfileReady && s.nbDropReady, isAll && rootHot && s.nbDropHot)}
        aria-current={active ? "true" : undefined}
        title={isAll && unfileReady ? "Drop to remove from folder" : undefined}
        onClick={() => {
          // "All notes" resets everything; clicking the active view again returns to All (folder kept).
          if (isAll) { onFilter(f); onFolder(null); }
          else onFilter(same(f, filter) ? { kind: "all" } : f);
        }}
      >
        <span className={s.nbIcon}>{icon}</span>
        <span className={s.nbLabel}>{label}</span>
        <span className={s.nbCount}>{count || ""}</span>
      </button>
    );
  };

  const ctx: RowCtx = { folderId: trashOpen ? null : folderId, onFolder, expanded, onExpand, totals, renamingId, setRenamingId, actions };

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
            <button type="button" className={s.treeTool} title={folderId ? "New note in this folder" : "New note"} aria-label="New note"
              onClick={() => actions.onNewNote(folderId)}>
              <FilePlus size={14} />
            </button>
            <button type="button" className={s.treeTool} title={folderId ? "New subfolder" : "New folder"} aria-label="New folder"
              onClick={() => actions.onNewFolder(folderId)}>
              <FolderPlus size={14} />
            </button>
          </div>
          <div
            ref={root.setNodeRef}
            className={cx(s.tree, unfileReady && s.treeDropReady, rootHot && s.treeDropRoot)}
            role="tree"
            aria-label="Folders"
            onClick={(e: MouseEvent) => { if (e.target === e.currentTarget) onFolder(null); }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && folderId) { e.preventDefault(); onFolder(null); }
            }}
            {...contextActions(() => [
              { label: "New folder", icon: <FolderPlus />, onSelect: () => actions.onNewFolder(null) },
              { label: "New note", icon: <FilePlus />, onSelect: () => actions.onNewNote(null) },
            ])}
          >
            {tree.map((n) => <FolderRow key={n.id} node={n} ctx={ctx} />)}
            {tree.length === 0 && (
              <button type="button" className={s.treeEmpty} onClick={() => actions.onNewFolder(null)}>
                <FolderPlus size={14} /> New folder
              </button>
            )}
          </div>
          <div className={s.nbList}>
            <button
              type="button"
              className={cx(s.nbItem, trashOpen && s.nbActive)}
              aria-current={trashOpen ? "true" : undefined}
              onClick={onTrash}
            >
              <span className={s.nbIcon}><Trash2 size={15} /></span>
              <span className={s.nbLabel}>Recently deleted</span>
              <span className={s.nbCount}>{trashCount || ""}</span>
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

interface RowCtx {
  folderId: string | null;
  onFolder: (id: string | null) => void;
  expanded: ReadonlySet<string>;
  onExpand: (id: string, open: boolean) => void;
  totals: Record<string, number>;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  actions: TreeActions;
}

const INDENT = 14;

function FolderRow({ node, ctx }: { node: FolderNode; ctx: RowCtx }) {
  const open = ctx.expanded.has(node.id);
  const active = ctx.folderId === node.id;
  const renaming = ctx.renamingId === node.id;
  const hasKids = node.children.length > 0;
  const { ref, listeners, isDragging } = useFolderDnd(node);
  const { hint } = useDropHint();
  const zone = hint?.target === node.id ? hint.zone : null;

  /** Select (and open); clicking the selected folder again deselects it. */
  const toggleSelect = () => {
    if (active) { ctx.onFolder(null); return; }
    ctx.onFolder(node.id);
    if (!open && hasKids) ctx.onExpand(node.id, true);
  };
  const rename = () => ctx.setRenamingId(node.id);

  const menu = (): MenuItem[] => [
    { label: "New note here", icon: <FilePlus />, onSelect: () => ctx.actions.onNewNote(node.id) },
    { label: "New subfolder", icon: <FolderPlus />, onSelect: () => ctx.actions.onNewFolder(node.id) },
    separator,
    { label: "Rename", icon: <Pencil />, shortcut: "F2", onSelect: rename },
    { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => ctx.actions.onDeleteFolder(node.id) },
  ];

  const onKey = (e: KeyboardEvent) => {
    if (renaming) return;
    if (e.key === "F2") { e.preventDefault(); rename(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleSelect(); }
    else if (e.key === "ArrowRight" && hasKids && !open) { e.preventDefault(); ctx.onExpand(node.id, true); }
    else if (e.key === "ArrowLeft" && hasKids && open) { e.preventDefault(); ctx.onExpand(node.id, false); }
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
        style={{ paddingLeft: 2 + node.depth * INDENT }}
        // The 2nd click of a double-click is ignored, so double-click renames without toggling the selection off.
        onClick={(e) => { if (e.detail < 2) toggleSelect(); }}
        onDoubleClick={(e) => { e.preventDefault(); if (!active) ctx.onFolder(node.id); rename(); }}
        onKeyDown={onKey}
        {...contextActions(menu)}
      >
        <button
          type="button"
          tabIndex={-1}
          className={cx(s.chev, open && s.chevOpen, !hasKids && s.chevEmpty)}
          aria-label={open ? "Collapse folder" : "Expand folder"}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); if (hasKids) ctx.onExpand(node.id, !open); }}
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
              title="New note here"
              aria-label={`New note in ${node.name}`}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); ctx.actions.onNewNote(node.id); }}
            >
              <FilePlus size={13} />
            </button>
          </>
        )}
      </div>
      {open && hasKids && (
        <div role="group" className={s.treeGroup} style={{ ["--guide" as string]: `${2 + node.depth * INDENT + 11}px` }}>
          {node.children.map((c) => <FolderRow key={c.id} node={c} ctx={ctx} />)}
        </div>
      )}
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
