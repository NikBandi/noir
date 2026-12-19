/** Notes: notebooks + folder tree | note list | editor, filling the whole window. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button, EmptyState } from "../../components/ui";
import { toast } from "../../app/contextMenu";
import { getSetting, setSetting } from "../../lib/settings";
import { listSubjects, type Subject } from "../todos/subjects";
import { onTodosChanged } from "../todos/repo";
import {
  createFolder, createNote, deleteFolder, deleteNote, folderNoteCounts, getNote, listFolders, listNoteStubs, listNotes,
  noteCounts, onNotesChanged, renameFolder, restoreFolder, restoreNote, setNotePinned,
  type Folder, type Note, type NoteCounts, type NoteFilter, type NoteStub, type NoteSummary,
} from "./repo";
import { uniqueName } from "./folders";
import { NotesDnd } from "./dnd";
import { NotebookPane, type TreeActions } from "./NotebookPane";
import { NoteList } from "./NoteList";
import { NoteEditor } from "./NoteEditor";
import s from "./notes.module.css";

const EMPTY_COUNTS: NoteCounts = { all: 0, pinned: 0, unfiled: 0, bySubject: {} };

/** No body at all: nothing saved yet, or only empty paragraphs (an empty list or a rule still counts as content). */
function isBlankBody(content: string): boolean {
  if (!content.trim()) return true;
  try {
    const doc = JSON.parse(content) as { type?: string; content?: { type?: string; content?: unknown[] }[] };
    return doc.type === "doc" && (doc.content ?? []).every((b) => b.type === "paragraph" && !b.content?.length);
  } catch {
    return false;
  }
}

export function NotesPage() {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [counts, setCounts] = useState<NoteCounts>(EMPTY_COUNTS);
  const [filter, setFilter] = useState<NoteFilter>({ kind: "all" });
  const [search, setSearch] = useState("");
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [current, setCurrent] = useState<Note | null>(null);
  const [focusTitle, setFocusTitle] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderCounts, setFolderCounts] = useState<Record<string, number>>({});
  const [stubs, setStubs] = useState<NoteStub[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [showNotes, setShowNotes] = useState(true);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const reqId = useRef(0);

  // ---- loading ----------------------------------------------------------------------------------------
  const loadList = useCallback(async () => {
    const id = ++reqId.current;
    const [list, c, fs, fc, st] = await Promise.all([listNotes(filter, search), noteCounts(), listFolders(), folderNoteCounts(), listNoteStubs()]);
    if (id !== reqId.current) return;
    setNotes(list);
    setCounts(c);
    setFolders(fs);
    setFolderCounts(fc);
    setStubs(st);
    setLoaded(true);
  }, [filter, search]);

  useEffect(() => { loadList().catch(console.error); }, [loadList]);
  useEffect(() => onNotesChanged(() => { loadList().catch(console.error); }), [loadList]);

  // A deleted folder can't stay selected.
  useEffect(() => {
    if (loaded && filter.kind === "folder" && !folders.some((f) => f.id === filter.id)) setFilter({ kind: "all" });
  }, [loaded, filter, folders]);

  useEffect(() => {
    const loadSubjects = () => listSubjects().then(setSubjects).catch(console.error);
    loadSubjects();
    return onTodosChanged(loadSubjects);
  }, []);

  // Restore last note, collapsed state, tree state.
  useEffect(() => {
    let alive = true;
    (async () => {
      const [lastId, col, exp, show] = await Promise.all([
        getSetting<string | null>("notes.lastId", null),
        getSetting("notes.collapsed", false),
        getSetting<string[]>("notes.expandedFolders", []),
        getSetting("notes.treeShowNotes", true),
      ]);
      if (!alive) return;
      setCollapsed(col);
      setExpanded(new Set(Array.isArray(exp) ? exp : []));
      setShowNotes(show);
      if (lastId) {
        const n = await getNote(lastId);
        if (alive && n) setCurrent((c) => c ?? n);
      }
    })().catch(console.error);
    return () => { alive = false; };
  }, []);

  // ---- actions ----------------------------------------------------------------------------------------
  const openNote = useCallback((n: Note | null) => {
    setFocusTitle(false);
    setCurrent(n);
    setSetting("notes.lastId", n?.id ?? null).catch(console.error);
  }, []);

  const open = useCallback(async (id: string) => {
    if (current?.id === id) return;
    const n = await getNote(id);
    if (n) openNote(n);
  }, [current?.id, openNote]);

  const setExpand = useCallback((id: string, isOpen: boolean) => {
    setExpanded((prev) => {
      if (prev.has(id) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.add(id); else next.delete(id);
      setSetting("notes.expandedFolders", [...next]).catch(console.error);
      return next;
    });
  }, []);

  const create = useCallback(async (folderId?: string | null) => {
    const inFolder = folderId !== undefined ? folderId : filter.kind === "folder" ? filter.id : null;
    const n = await createNote({ subjectId: filter.kind === "subject" ? filter.id : null, folderId: inFolder });
    if (inFolder) setExpand(inFolder, true);
    setSearch("");
    setFocusTitle(true);
    setCurrent(n);
    setSetting("notes.lastId", n.id).catch(console.error);
  }, [filter, setExpand]);

  const remove = useCallback(async (id: string) => {
    const idx = notes.findIndex((n) => n.id === id);
    const next = notes[idx + 1] ?? notes[idx - 1] ?? null;
    const title = stubs.find((n) => n.id === id)?.title ?? "";
    await deleteNote(id);
    if (current?.id === id) {
      if (next && next.id !== id) openNote(await getNote(next.id));
      else openNote(null);
    }
    toast(`Deleted “${title || "Untitled"}”`, {
      undo: () => {
        (async () => {
          await restoreNote(id);
          const n = await getNote(id);
          if (n) openNote(n);
        })().catch(console.error);
      },
    });
  }, [notes, stubs, current?.id, openNote]);

  const treeActions: TreeActions = useMemo(() => ({
    onOpenNote: (id) => { open(id).catch(console.error); },
    onNewNote: (folderId) => { create(folderId).catch(console.error); },
    onNewFolder: (parentId) => {
      createFolder(uniqueName(folders, parentId), parentId)
        .then((f) => { if (parentId) setExpand(parentId, true); setRenamingId(f.id); })
        .catch(console.error);
    },
    onRenameFolder: (id, name) => { renameFolder(id, name).catch(console.error); },
    onDeleteFolder: (id) => {
      const name = folders.find((f) => f.id === id)?.name ?? "folder";
      deleteFolder(id)
        .then((del) => toast(`Deleted folder “${name}”`, { undo: () => void restoreFolder(del) }))
        .catch(console.error);
    },
    onDeleteNote: (id) => { remove(id).catch(console.error); },
  }), [folders, open, create, remove, setExpand]);

  const toggleCollapsed = () => {
    setCollapsed((c) => { setSetting("notes.collapsed", !c).catch(console.error); return !c; });
  };

  const toggleShowNotes = (v: boolean) => {
    setShowNotes(v);
    setSetting("notes.treeShowNotes", v).catch(console.error);
  };

  // Leaving a note that never got a title or any body text: drop it silently instead of littering the list.
  const currentId = current?.id ?? null;
  const currentIdRef = useRef(currentId);
  currentIdRef.current = currentId;
  useEffect(() => {
    if (!currentId) return;
    return () => {
      // The editor's unmount flush has already queued its save; repo calls run in order, so this reads after it.
      (async () => {
        if (currentIdRef.current === currentId) return; // still open (StrictMode re-run, or leaving the page)
        const n = await getNote(currentId);
        if (n && !n.title.trim() && !n.pinned && !n.todo_id && !n.event_id && isBlankBody(n.content)) await deleteNote(currentId);
      })().catch(console.error);
    };
  }, [currentId]);

  // Ctrl+N anywhere on this screen (by physical key, so it works on non-Latin layouts too).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyN") {
        e.preventDefault();
        create().catch(console.error);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [create]);

  const empty = loaded && counts.all === 0 && !current && folders.length === 0;
  // The open note may have been moved since it was loaded; the stub list is current.
  const currentFolderId = current ? (stubs.find((n) => n.id === current.id)?.folder_id ?? current.folder_id) : null;

  return (
    <div className={s.root}>
      <NotesDnd folders={folders} onExpand={(id) => setExpand(id, true)}>
        <NotebookPane
          collapsed={collapsed}
          subjects={subjects}
          counts={counts}
          filter={filter}
          onFilter={setFilter}
          onToggle={toggleCollapsed}
          folders={folders}
          folderCounts={folderCounts}
          stubs={stubs}
          selectedNoteId={current?.id ?? null}
          expanded={expanded}
          onExpand={setExpand}
          showNotes={showNotes}
          onShowNotes={toggleShowNotes}
          renamingId={renamingId}
          setRenamingId={setRenamingId}
          actions={treeActions}
        />
        {empty ? (
          <div className={s.emptyWrap}>
            <EmptyState title="No notes yet">
              <p className={s.emptyHint}>Capture lecture notes, meeting minutes, ideas. Everything autosaves.</p>
              <Button variant="primary" onClick={() => create()}><Plus size={16} /> New note</Button>
              <span className={s.emptyKbd}><kbd>Ctrl</kbd> <kbd>N</kbd></span>
            </EmptyState>
          </div>
        ) : (
          <>
            <NoteList
              notes={notes}
              subjects={subjects}
              folders={folders}
              search={search}
              onSearch={setSearch}
              selectedId={current?.id ?? null}
              onSelect={(id) => { open(id).catch(console.error); }}
              onCreate={() => { create().catch(console.error); }}
              collapsed={collapsed}
              onExpand={toggleCollapsed}
              filter={filter}
              onDelete={(id) => { remove(id).catch(console.error); }}
              onTogglePin={(id, pinned) => {
                setNotePinned(id, pinned)
                  .then(() => setCurrent((c) => (c && c.id === id ? { ...c, pinned } : c)))
                  .catch(console.error);
              }}
            />
            <section className={s.editorPane}>
              {current ? (
                <NoteEditor
                  key={current.id}
                  note={current}
                  subjects={subjects}
                  folders={folders}
                  folderId={currentFolderId}
                  onOpenFolder={(id) => {
                    setFilter(id ? { kind: "folder", id } : { kind: "all" });
                    if (id) setExpand(id, true);
                  }}
                  autoFocusTitle={focusTitle}
                  onDelete={(id) => { remove(id).catch(console.error); }}
                />
              ) : (
                <div className={s.emptyWrap}>
                  <EmptyState title="No note selected">
                    <Button onClick={() => create()}><Plus size={16} /> New note</Button>
                  </EmptyState>
                </div>
              )}
            </section>
          </>
        )}
      </NotesDnd>
    </div>
  );
}
