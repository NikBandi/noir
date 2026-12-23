/** Notes: drill-down navigation pane | editor, filling the whole window. */
import { captureLefts, cancelGlides, glideFromLefts, type FlipSnapshot } from "../../lib/flip";
import { comboParts, useShortcut } from "../../app/shortcuts";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { dur, ease, useReduceMotion } from "../../lib/motion";
import { PanelLeftOpen, Plus } from "lucide-react";
import { Button, EmptyState, Modal } from "../../components/ui";
import { toast } from "../../app/contextMenu";
import { getSetting, setSetting } from "../../lib/settings";
import { listSubjects, type Subject } from "../todos/subjects";
import { onTodosChanged } from "../todos/repo";
import {
  createFolder, createNote, deleteFolder, deleteNote, emptyTrash, folderDeleteStats, folderNoteCounts, getNote, listFolders,
  listNoteStubs, listNotes, listTrash, noteCounts, onNotesChanged, purgeTrashItem, renameFolder, restoreFolder, restoreNote,
  setNotePinned, updateNote,
  type Folder, type Note, type NoteCounts, type NoteStub, type NoteSummary, type TrashItem,
} from "./repo";
import { uniqueName } from "./folders";
import { NotesDnd } from "./dnd";
import { announceLayoutGlide } from "../../components/caret";
import { NotebookPane, type PaneView, type TreeActions } from "./NotebookPane";
import { NoteEditor, flushOpenNote } from "./NoteEditor";
import { TrashPreview } from "./Trash";
import s from "./notes.module.css";
import { sfx } from "../../lib/sfx";

interface Confirm { title: string; body: string; action: string; run: () => void }

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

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
  /** What the navigation pane shows: the main level, a folder, a filtered list, or the trash. */
  const [view, setViewState] = useState<PaneView>({ kind: "main" });
  const [search, setSearch] = useState("");
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [current, setCurrent] = useState<Note | null>(null);
  const [focusTitle, setFocusTitle] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  /** The last open note has been looked up: until then the empty editor state stays hidden, so it never flashes. */
  const [restored, setRestored] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderCounts, setFolderCounts] = useState<Record<string, number>>({});
  const [stubs, setStubs] = useState<NoteStub[]>([]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [trashSel, setTrashSel] = useState<TrashItem | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  /** Bumped to remount the editor when the open note's title changes from outside it (tree rename). */
  const [editorRev, setEditorRev] = useState(0);
  const reqId = useRef(0);
  const trashOpen = view.kind === "trash" && !search.trim();
  /** The folder level being shown (new notes / folders land here). */
  const folderId = view.kind === "folder" ? view.id : null;
  const filter = view.kind === "filter" && !search.trim() ? view.filter : ({ kind: "all" } as const);
  const filterKey = filter.kind === "subject" ? `subject:${filter.id}` : filter.kind;

  // ---- loading ----------------------------------------------------------------------------------------
  const loadList = useCallback(async () => {
    const id = ++reqId.current;
    const [list, c, fs, fc, st, tr] = await Promise.all([
      listNotes(filter, search), noteCounts(), listFolders(), folderNoteCounts(), listNoteStubs(), listTrash(),
    ]);
    if (id !== reqId.current) return;
    setTrash(tr);
    setTrashSel((sel) => (sel && tr.some((x) => x.id === sel.id) ? sel : null));
    setNotes(list);
    setCounts(c);
    setFolders(fs);
    setFolderCounts(fc);
    setStubs(st);
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filterKey stands for filter
  }, [filterKey, search]);

  useEffect(() => { loadList().catch(console.error); }, [loadList]);
  useEffect(() => onNotesChanged(() => { loadList().catch(console.error); }), [loadList]);

  /** Navigate the pane. Folder levels are remembered across launches; filters and the trash are not. */
  const setView = useCallback((v: PaneView) => {
    setViewState(v);
    setSearch("");
    setSetting("notes.folderId", v.kind === "folder" ? v.id : null).catch(console.error);
  }, []);

  // A deleted folder can't stay open.
  useEffect(() => {
    if (loaded && folderId && !folders.some((f) => f.id === folderId)) setView({ kind: "main" });
  }, [loaded, folderId, folders, setView]);

  useEffect(() => {
    const loadSubjects = () => listSubjects().then(setSubjects).catch(console.error);
    loadSubjects();
    return onTodosChanged(loadSubjects);
  }, []);

  // Restore last note and tree state. The notes column always starts open: a remembered collapse made it look missing.
  useEffect(() => {
    let alive = true;
    (async () => {
      const [lastId, fid] = await Promise.all([
        getSetting<string | null>("notes.lastId", null),
        getSetting<string | null>("notes.folderId", null),
      ]);
      if (!alive) return;
      // Validated against the live folder list once it loads (see the effect above).
      if (typeof fid === "string") setViewState((cur) => (cur.kind === "main" ? { kind: "folder", id: fid } : cur));
      if (lastId) {
        const n = await getNote(lastId);
        if (alive && n) setCurrent((c) => c ?? n);
      }
    })().catch(console.error).finally(() => { if (alive) setRestored(true); });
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

  const create = useCallback(async (target?: string | null) => {
    const inFolder = target !== undefined ? target : folderId;
    const n = await createNote({ subjectId: filter.kind === "subject" ? filter.id : null, folderId: inFolder });
    sfx("pop");
    // Reveal it: show its folder level (filter views already list it).
    if (view.kind !== "filter" || inFolder) setView(inFolder ? { kind: "folder", id: inFolder } : { kind: "main" });
    else setSearch("");
    setFocusTitle(true);
    setCurrent(n);
    setSetting("notes.lastId", n.id).catch(console.error);
  }, [filter, folderId, view.kind, setView]);

  const remove = useCallback(async (id: string) => {
    const idx = notes.findIndex((n) => n.id === id);
    const next = notes[idx + 1] ?? notes[idx - 1] ?? null;
    const title = stubs.find((n) => n.id === id)?.title ?? "";
    // A pending save landing after the delete would resave the note in the trash.
    if (current?.id === id) await flushOpenNote();
    await deleteNote(id);
    sfx("whoosh");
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
    onNewNote: (folderId) => { create(folderId).catch(console.error); },
    onNewFolder: (parentId) => {
      createFolder(uniqueName(folders, parentId), parentId)
        .then((f) => { setView(parentId ? { kind: "folder", id: parentId } : { kind: "main" }); setRenamingId(f.id); })
        .catch(console.error);
    },
    onRenameFolder: (id, name) => { renameFolder(id, name).catch(console.error); },
    onDeleteFolder: (id) => {
      const name = folders.find((f) => f.id === id)?.name ?? "folder";
      const run = () => {
        // The open note may be inside; flush its pending save first (a no-op when nothing is pending).
        flushOpenNote()
          .then(() => deleteFolder(id))
          .then(async (del) => {
            toast(`Deleted folder “${name}”`, { undo: () => void restoreFolder(del).catch((e) => { console.error(e); toast("Couldn't restore the folder."); }) });
            // The open note may have gone with it.
            const open = currentIdRef.current;
            if (open && !(await getNote(open))) openNote(null);
          })
          .catch(console.error);
      };
      folderDeleteStats(id).then((st) => {
        if (!st.folders && !st.notes) { run(); return; } // empty: nothing to lose, undo toast is enough
        const what = [st.folders && plural(st.folders, "folder"), st.notes && plural(st.notes, "note")].filter(Boolean).join(", ");
        setConfirm({
          title: `Delete “${name}” and everything in it?`,
          body: `${what}. You can restore them from Recently deleted.`,
          action: "Delete",
          run,
        });
      }).catch(console.error);
    },
    onOpenNote: (id) => { open(id).catch(console.error); },
    onRenameNote: (id, title) => {
      // Save the open editor first: the reload below would otherwise show (and later save over) a body
      // that's missing the last ~400ms of typing.
      (currentIdRef.current === id ? flushOpenNote() : Promise.resolve())
        .then(() => updateNote(id, { title }))
        .then(async () => {
          if (currentIdRef.current !== id) return;
          const n = await getNote(id);
          if (n && currentIdRef.current === id) { setCurrent(n); setEditorRev((r) => r + 1); }
        })
        .catch(console.error);
    },
    onTogglePin: (id, pinned) => {
      setNotePinned(id, pinned)
        .then(() => setCurrent((c) => (c && c.id === id ? { ...c, pinned } : c)))
        .catch(console.error);
    },
    onDeleteNote: (id) => { remove(id).catch(console.error); },
  }), [folders, create, setView, openNote, open, remove]);

  // ---- trash --------------------------------------------------------------------------------------------
  const restoreItem = useCallback((it: TrashItem) => {
    (it.kind === "folder" ? restoreFolder(it.id) : restoreNote(it.id))
      .then(() => toast(`Restored “${it.name || "Untitled"}”`))
      .catch(console.error);
  }, []);
  const purgeItem = useCallback((it: TrashItem) => {
    setConfirm({
      title: `Delete “${it.name || "Untitled"}” forever?`,
      body: it.kind === "folder" ? "The folder and its contents will be deleted forever." : "This can't be undone.",
      action: "Delete forever",
      run: () => { purgeTrashItem(it.kind, it.id).catch(console.error); },
    });
  }, []);
  const askEmptyTrash = () => setConfirm({
    title: "Empty Recently deleted?",
    body: `${plural(trash.length, "item")} will be deleted forever. This can't be undone.`,
    action: "Empty trash",
    run: () => { emptyTrash().catch(console.error); },
  });

  // Where each block of the editor pane sat before the column toggled; the layout effect glides them from there.
  const paneBefore = useRef<FlipSnapshot | null>(null);
  const paneGlides = useRef<Animation[]>([]);
  const toggleCollapsed = () => {
    const pane = rootRef.current?.querySelector(`.${s.editorPane}`);
    if (pane) { cancelGlides(paneGlides.current); paneBefore.current = captureLefts(pane); }
    setCollapsed((c) => !c);
  };

  // Collapse / expand: the column's width changes once (CSS), then the editor pane FLIP-glides from where it was
  // while the column's inner slides, both via WAAPI with one timing so they move in lockstep (as the app sidebar).
  const rootRef = useRef<HTMLDivElement>(null);
  const reduce = useReduceMotion();
  const firstCollapse = useRef(true);
  useLayoutEffect(() => {
    if (firstCollapse.current) { firstCollapse.current = false; return; }
    const root = rootRef.current;
    const inner = root?.querySelector<HTMLElement>(`.${s.nbInner}`);
    const pane = root?.querySelector<HTMLElement>(`.${s.editorPane}`);
    if (!inner || !pane || reduce) { announceLayoutGlide(0); return; }
    const w = inner.offsetWidth + 1; // the column plus its border
    const timing = { duration: (collapsed ? dur.base : dur.panel) * 1000, easing: `cubic-bezier(${ease.drawer.join(",")})` };
    inner.getAnimations().forEach((a) => { if (!(a instanceof CSSTransition)) a.cancel(); });
    // Each block glides from where it was: centred content (the note) moves half as far as the pane's edge.
    const before = paneBefore.current; paneBefore.current = null;
    if (before) paneGlides.current = glideFromLefts(pane, before, timing);
    announceLayoutGlide(timing.duration);
    inner.animate(collapsed
      ? [{ transform: "translateX(0)" }, { transform: `translateX(${-w}px)` }]
      : [{ transform: `translateX(${-w}px)` }, { transform: "translateX(0)" }],
      // Collapsing holds the off-screen end until the column hides (its fade outlasts the slide).
      { ...timing, fill: collapsed ? "forwards" : "none" });
  }, [collapsed, reduce]);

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
  useShortcut({
    id: "notes.new", keys: "Mod+N", label: "New note", group: "Notes", scope: "notes", allowInInputs: true,
    run: () => { create().catch(console.error); },
  });

  const empty = loaded && counts.all === 0 && !current && folders.length === 0 && !trashOpen;
  // The open note may have been moved since it was loaded; the stub list is current.
  const currentFolderId = current ? (stubs.find((n) => n.id === current.id)?.folder_id ?? current.folder_id) : null;

  const editor = current ? (
    <NoteEditor
      key={`${current.id}:${editorRev}`}
      note={current}
      subjects={subjects}
      folders={folders}
      folderId={currentFolderId}
      onOpenFolder={(id) => setView(id ? { kind: "folder", id } : { kind: "main" })}
      autoFocusTitle={focusTitle}
      onDelete={(id) => { remove(id).catch(console.error); }}
    />
  ) : !restored ? null : (
    <div className={s.emptyWrap}>
      <EmptyState title="No note open">
        <Button onClick={() => create()}><Plus size={16} /> New note</Button>
      </EmptyState>
    </div>
  );

  const trashPreview = trashSel?.kind === "note" ? (
    <TrashPreview key={trashSel.id} id={trashSel.id} onRestore={() => restoreItem(trashSel)} onPurge={() => purgeItem(trashSel)} />
  ) : (
    <div className={s.emptyWrap}>
      <EmptyState title={trashSel ? `“${trashSel.name || "Untitled"}”` : "Recently deleted"}>
        {trashSel && <Button variant="primary" onClick={() => restoreItem(trashSel)}>Restore</Button>}
      </EmptyState>
    </div>
  );

  return (
    <div className={s.root} ref={rootRef}>
      <NotesDnd folders={folders} onSpring={(id) => setView(id ? { kind: "folder", id } : { kind: "main" })}>
        <NotebookPane
          collapsed={collapsed}
          onToggle={toggleCollapsed}
          subjects={subjects}
          counts={counts}
          view={view}
          onView={setView}
          search={search}
          onSearch={setSearch}
          notes={notes}
          folders={folders}
          folderCounts={folderCounts}
          openNoteId={trashOpen ? null : current?.id ?? null}
          renamingId={renamingId}
          setRenamingId={setRenamingId}
          actions={treeActions}
          trash={{ items: trash, selectedId: trashSel?.id ?? null, onSelect: setTrashSel, onRestore: restoreItem, onPurge: purgeItem, onEmpty: askEmptyTrash }}
        />
        <section className={s.editorPane}>
          {collapsed && (
            <span className={s.paneReveal}>
              <Button variant="ghost" onClick={toggleCollapsed}><PanelLeftOpen size={15} /> Notes</Button>
            </span>
          )}
          {empty ? (
            <div className={s.emptyWrap}>
              <EmptyState title="No notes yet">
                <Button variant="primary" onClick={() => create()}><Plus size={16} /> New note</Button>
                <span className={s.emptyKbd}>{comboParts("Mod+N").map((k, i) => <Fragment key={i}>{i > 0 && " "}<kbd>{k}</kbd></Fragment>)}</span>
              </EmptyState>
            </div>
          ) : trashOpen ? trashPreview : editor}
        </section>
      </NotesDnd>
      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ""}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="primary" autoFocus onClick={() => { const c = confirm; setConfirm(null); c?.run(); }}>{confirm?.action}</Button>
        </>}
      >
        <p className={s.confirmBody}>{confirm?.body}</p>
      </Modal>
    </div>
  );
}
