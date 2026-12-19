/**
 * Drag notes onto folders and folders into / between folders (pointer sensor: native HTML5 DnD
 * doesn't work in WebView2). Wraps the navigation pane.
 *
 * Folder rows are drop targets with three zones: the top and bottom quarter reorder (land before /
 * after that folder as a sibling), the middle nests. Notes always go *into* the folder. The empty
 * space of the current level and the back button are "whole" targets (always into: that folder, or the root).
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  DndContext, DragOverlay, MeasuringStrategy, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragMoveEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { FileText, Folder as FolderIcon } from "lucide-react";
import { toast } from "../../app/contextMenu";
import { descendantIds } from "./folders";
import { moveFolder, moveNote, type Folder } from "./repo";
import s from "./notes.module.css";

export type DragData =
  | { type: "note"; id: string; title: string; folderId: string | null }
  | { type: "folder"; id: string; name: string };

type DropData = { type: "folder"; id: string; whole?: boolean } | { type: "root" };

export type DropZone = "inside" | "before" | "after";
export interface DropHint { target: string | "root"; zone: DropZone }

const HintCtx = createContext<{ hint: DropHint | null; dragging: DragData | null }>({ hint: null, dragging: null });
export const useDropHint = () => useContext(HintCtx);

/** Folder rows win over the root zone they sit in. */
const collide: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const folder = hits.filter((h) => !String(h.id).startsWith("root"));
  return folder.length ? [folder[folder.length - 1]] : hits;
};

const EXPAND_DELAY = 600;
/** Spring-loaded folders add rows mid-drag; keep measuring them. */
const MEASURING = { droppable: { strategy: MeasuringStrategy.Always } };

export function NotesDnd({ folders, onSpring, children }: {
  folders: Folder[];
  /** Hovering a folder (or the back button) while dragging navigates into it. */
  onSpring: (folderId: string | null) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [dragging, setDragging] = useState<DragData | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const hintRef = useRef<DropHint | null>(null);
  const expandTimer = useRef<number | undefined>(undefined);
  const expandFor = useRef<string | null>(null);

  useEffect(() => () => window.clearTimeout(expandTimer.current), []);

  const update = useCallback((e: DragMoveEvent) => {
    const data = e.active.data.current as DragData | undefined;
    const over = e.over;
    const drop = over?.data.current as DropData | undefined;
    let next: DropHint | null = null;
    if (data && over && drop) {
      const parentOf = (id: string) => folders.find((f) => f.id === id)?.parent_id ?? null;
      if (drop.type === "root") {
        const already = data.type === "note" ? !data.folderId : parentOf(data.id) === null;
        next = already ? null : { target: "root", zone: "inside" };
      }
      else if (data.type === "note") next = data.folderId === drop.id ? null : { target: drop.id, zone: "inside" };
      else if (drop.whole) {
        next = descendantIds(folders, data.id).has(drop.id) || parentOf(data.id) === drop.id ? null : { target: drop.id, zone: "inside" };
      }
      else if (!descendantIds(folders, data.id).has(drop.id)) {
        const start = e.activatorEvent as PointerEvent;
        const y = start.clientY + e.delta.y;
        const r = over.rect;
        const f = (y - r.top) / Math.max(1, r.height);
        next = { target: drop.id, zone: f < 0.25 ? "before" : f > 0.75 ? "after" : "inside" };
      }
    }
    const prev = hintRef.current;
    if (prev?.target !== next?.target || prev?.zone !== next?.zone) {
      hintRef.current = next;
      setHint(next);
    }
    // Spring-load: hovering a folder row (or the back button) navigates there. Not the level's own empty space.
    const springy = !!over && !String(over.id).startsWith("root-level");
    const hoverId = next && springy && next.zone === "inside" ? next.target : null;
    if (hoverId !== expandFor.current) {
      window.clearTimeout(expandTimer.current);
      expandFor.current = hoverId;
      if (hoverId) expandTimer.current = window.setTimeout(() => onSpring(hoverId === "root" ? null : hoverId), EXPAND_DELAY);
    }
  }, [folders, onSpring]);

  const reset = () => {
    window.clearTimeout(expandTimer.current);
    expandFor.current = null;
    hintRef.current = null;
    setHint(null);
    setDragging(null);
  };

  const onStart = (e: DragStartEvent) => setDragging((e.active.data.current as DragData | undefined) ?? null);

  const onEnd = (e: DragEndEvent) => {
    const data = e.active.data.current as DragData | undefined;
    const h = hintRef.current;
    reset();
    if (!data || !h) return;
    const target = h.target === "root" ? null : folders.find((f) => f.id === h.target) ?? null;
    if (h.target !== "root" && !target) return;
    if (data.type === "note") {
      const to = target?.id ?? null;
      if (to === data.folderId) return;
      moveNote(data.id, to)
        .then(() => toast(`Moved “${data.title || "Untitled"}” to ${target?.name ?? "no folder"}`,
          { undo: () => void moveNote(data.id, data.folderId) }))
        .catch(console.error);
      return;
    }
    let op: Promise<boolean>;
    if (!target) op = moveFolder(data.id, null);
    else if (h.zone === "inside") op = moveFolder(data.id, target.id);
    else {
      const sibs = folders
        .filter((f) => f.parent_id === target.parent_id && f.id !== data.id)
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
      const i = sibs.findIndex((f) => f.id === target.id);
      const before = h.zone === "before" ? target.id : sibs[i + 1]?.id ?? null;
      op = moveFolder(data.id, target.parent_id, before);
    }
    op.catch(console.error);
  };

  return (
    <DndContext sensors={sensors} collisionDetection={collide} measuring={MEASURING} onDragStart={onStart} onDragMove={update} onDragOver={update} onDragEnd={onEnd} onDragCancel={reset}>
      <HintCtx.Provider value={{ hint, dragging }}>{children}</HintCtx.Provider>
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className={s.dragGhost}>
            {dragging.type === "note" ? <FileText size={13} /> : <FolderIcon size={13} />}
            <span>{(dragging.type === "note" ? dragging.title : dragging.name) || "Untitled"}</span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

/** Drag source props for a note row. Only pointer listeners: the row keeps its own role and keyboard. */
export function useNoteDrag(note: { id: string; title: string; folder_id: string | null }, prefix = "note") {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `${prefix}:${note.id}`,
    data: { type: "note", id: note.id, title: note.title, folderId: note.folder_id } satisfies DragData,
  });
  return { ref: setNodeRef, listeners, isDragging };
}

export function useFolderDnd(folder: Folder) {
  const drag = useDraggable({ id: `folder:${folder.id}`, data: { type: "folder", id: folder.id, name: folder.name } satisfies DragData });
  const drop = useDroppable({ id: `drop:${folder.id}`, data: { type: "folder", id: folder.id } satisfies DropData });
  const ref = useCallback((el: HTMLElement | null) => { drag.setNodeRef(el); drop.setNodeRef(el); }, [drag.setNodeRef, drop.setNodeRef]);
  return { ref, listeners: drag.listeners, isDragging: drag.isDragging };
}

/** A drop target meaning "no folder / top level". Several can exist (ids must start with "root"). */
export function useRootDrop(id = "root", disabled = false) {
  return useDroppable({ id, disabled, data: { type: "root" } satisfies DropData });
}

/** "Into this folder" over a whole area (a level's empty space, the back button). The id must start with "root". */
export function useWholeDrop(id: string, folderId: string | null, disabled = false) {
  return useDroppable({
    id, disabled,
    data: (folderId ? { type: "folder", id: folderId, whole: true } : { type: "root" }) satisfies DropData,
  });
}
