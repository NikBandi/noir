/** "Recently deleted": the trash list (pane 2) and a read-only preview of a trashed note (pane 3). */
import { useEffect, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { FileText, Folder as FolderIcon, PanelLeftOpen, RotateCcw, Trash2 } from "lucide-react";
import { Button, IconButton, cx } from "../../components/ui";
import { contextActions, type MenuItem } from "../../app/contextMenu";
import { TRASH_DAYS, getNoteAny, type Note, type TrashItem } from "./repo";
import { relativeDate } from "./text";
import s from "./notes.module.css";
import e from "./editor.module.css";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function TrashList({ items, selectedId, onSelect, onRestore, onPurge, onEmpty, collapsed, onExpand }: {
  items: TrashItem[];
  selectedId: string | null;
  onSelect: (item: TrashItem) => void;
  onRestore: (item: TrashItem) => void;
  onPurge: (item: TrashItem) => void;
  onEmpty: () => void;
  collapsed: boolean;
  onExpand: () => void;
}) {
  const menu = (it: TrashItem): MenuItem[] => [
    { label: "Restore", icon: <RotateCcw />, onSelect: () => onRestore(it) },
    { label: "Delete forever", icon: <Trash2 />, danger: true, onSelect: () => onPurge(it) },
  ];
  return (
    <section className={s.listPane}>
      <header className={s.listHeader}>
        {collapsed && <IconButton label="Show notebooks" size="sm" onClick={onExpand}><PanelLeftOpen size={16} /></IconButton>}
        <h2 className={s.listTitle}>Recently deleted</h2>
        {items.length > 0 && (
          <button type="button" className={s.newBtn} onClick={onEmpty}>
            <Trash2 size={14} /> <span>Empty</span>
          </button>
        )}
      </header>
      <p className={s.trashHint}>Items are deleted forever after {TRASH_DAYS} days.</p>
      <div className={s.rows} role="listbox" aria-label="Recently deleted">
        {items.length === 0 && <div className={s.rowsEmpty}>Nothing in the trash</div>}
        {items.map((it) => (
          <div
            key={`${it.kind}:${it.id}`}
            role="option"
            aria-selected={it.id === selectedId}
            className={cx(s.row, it.id === selectedId && s.rowActive)}
            onClick={() => onSelect(it)}
            {...contextActions(() => menu(it))}
          >
            <div className={s.rowTop}>
              <span className={s.trashIcon}>{it.kind === "folder" ? <FolderIcon size={13} /> : <FileText size={13} />}</span>
              <span className={cx(s.rowTitle, !it.name && s.untitled)}>{it.name || "Untitled"}</span>
              <span className={s.trashActions}>
                <IconButton label="Restore" size="sm" onClick={(ev) => { ev.stopPropagation(); onRestore(it); }}><RotateCcw size={13} /></IconButton>
                <IconButton label="Delete forever" size="sm" onClick={(ev) => { ev.stopPropagation(); onPurge(it); }}><Trash2 size={13} /></IconButton>
              </span>
            </div>
            <div className={s.rowMeta}>
              <span>Deleted {relativeDate(it.deleted_at)}</span>
              <span className={s.rowSubject}>from {it.location || "top level"}</span>
            </div>
            {it.kind === "folder" && (
              <div className={s.rowMeta}>{[plural(it.folders ?? 0, "folder"), plural(it.notes ?? 0, "note")].join(", ")} inside</div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const extensions = [StarterKit, TaskList, TaskItem.configure({ nested: true })];

/** A trashed note, read-only, with a Restore banner. */
export function TrashPreview({ id, onRestore, onPurge }: { id: string; onRestore: () => void; onPurge: () => void }) {
  const [note, setNote] = useState<Note | null>(null);
  useEffect(() => {
    let alive = true;
    getNoteAny(id).then((n) => { if (alive) setNote(n); }).catch(console.error);
    return () => { alive = false; };
  }, [id]);
  const editor = useEditor({ extensions, editable: false, content: "" }, []);
  useEffect(() => {
    if (!editor || !note) return;
    let doc: unknown = "";
    try { doc = note.content ? JSON.parse(note.content) : ""; } catch { doc = note.plain_text; }
    editor.commands.setContent(doc as Parameters<typeof editor.commands.setContent>[0]);
  }, [editor, note]);

  return (
    <div className={e.wrap}>
      <div className={s.trashBanner} role="status">
        <span>This note is in Recently deleted.</span>
        <Button size="sm" variant="primary" onClick={onRestore}><RotateCcw size={14} /> Restore</Button>
        <Button size="sm" variant="ghost" onClick={onPurge}>Delete forever</Button>
      </div>
      <div className={e.scroll}>
        <div className={e.column}>
          <h1 className={cx(e.title, !note?.title && s.untitled)}>{note?.title || "Untitled"}</h1>
          <EditorContent editor={editor} className={e.body} />
        </div>
      </div>
    </div>
  );
}
