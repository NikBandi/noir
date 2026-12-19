/** Folder tree helpers shared by the notebook tree, the note list menus and the editor breadcrumb. */
import { Check, Folder as FolderIcon, FolderInput, Inbox } from "lucide-react";
import { toast, type MenuAction } from "../../app/contextMenu";
import { moveNote, type Folder } from "./repo";

export interface FolderNode extends Folder {
  children: FolderNode[];
  depth: number;
}

/**
 * Nest folders by parent. Orphans (parent deleted or missing) land at the top level, and so does a folder
 * caught in a parent cycle (otherwise the whole cycle would be unreachable and vanish from the tree).
 */
export function buildTree(folders: Folder[]): FolderNode[] {
  const byId = new Map<string, FolderNode>(folders.map((f) => [f.id, { ...f, children: [], depth: 0 }]));
  const roots: FolderNode[] = [];
  for (const n of byId.values()) {
    const parent = n.parent_id ? byId.get(n.parent_id) : undefined;
    (parent ? parent.children : roots).push(n);
  }
  const reached = new Set<string>();
  const reach = (list: FolderNode[]) => {
    for (const n of list) if (!reached.has(n.id)) { reached.add(n.id); reach(n.children); }
  };
  reach(roots);
  for (const n of byId.values()) {
    if (reached.has(n.id)) continue;
    // Cut the link into the cycle and promote this folder; the rest of its cycle now hangs under it.
    const parent = n.parent_id ? byId.get(n.parent_id) : undefined;
    if (parent) parent.children = parent.children.filter((c) => c !== n);
    roots.push(n);
    reach([n]);
  }
  const sort = (list: FolderNode[], depth: number) => {
    list.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    for (const n of list) { n.depth = depth; sort(n.children, depth + 1); }
  };
  sort(roots, 0);
  return roots;
}

/** Depth-first order, each with its depth: for flat pickers. */
export function flatten(tree: FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (list: FolderNode[]) => { for (const n of list) { out.push(n); walk(n.children); } };
  walk(tree);
  return out;
}

/** Root-first chain of folders ending at `id` ([] for null or an unknown id). Cycle-safe. */
export function folderPath(folders: Folder[], id: string | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: Folder[] = [];
  const seen = new Set<string>();
  for (let cur = id ? byId.get(id) : undefined; cur && !seen.has(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) {
    seen.add(cur.id);
    out.unshift(cur);
  }
  return out;
}

export const pathLabel = (folders: Folder[], id: string | null) => folderPath(folders, id).map((f) => f.name).join(" / ");

/** `id` itself plus every folder nested under it. */
export function descendantIds(folders: Folder[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

/** A name that doesn't clash with its siblings: "New folder", "New folder 2", ... */
export function uniqueName(folders: Folder[], parentId: string | null, base = "New folder"): string {
  const taken = new Set(folders.filter((f) => f.parent_id === parentId).map((f) => f.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

/** "Move to folder ›" submenu for a note's context menu, with an undo toast. */
export function moveToFolderItem(noteId: string, title: string, currentFolderId: string | null, folders: Folder[]): MenuAction {
  const live = new Set(folders.map((f) => f.id));
  const current = currentFolderId && live.has(currentFolderId) ? currentFolderId : null;
  const go = async (target: string | null) => {
    if (target === current) return;
    await moveNote(noteId, target);
    const where = target ? (folders.find((f) => f.id === target)?.name ?? "folder") : "no folder";
    toast(`Moved “${title || "Untitled"}” to ${where}`, { undo: () => void moveNote(noteId, current) });
  };
  const flat = flatten(buildTree(folders));
  return {
    label: "Move to folder",
    icon: <FolderInput />,
    submenu: [
      { label: "No folder", icon: current === null ? <Check /> : <Inbox />, onSelect: () => go(null) },
      ...(flat.length
        ? flat.map((f): MenuAction => ({
          // The menu has one submenu level, so nesting shows as the folder's path.
          label: pathLabel(folders, f.id),
          icon: f.id === current ? <Check /> : <FolderIcon />,
          onSelect: () => go(f.id),
        }))
        : [{ label: "No folders yet", disabled: true }]),
    ],
  };
}
