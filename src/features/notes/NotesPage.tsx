/** Notes: notebooks | note list | editor, filling the whole window. */
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Plus } from "lucide-react";
import { Button, EmptyState } from "../../components/ui";
import { getSetting, setSetting } from "../../lib/settings";
import { listSubjects, type Subject } from "../todos/subjects";
import { onTodosChanged } from "../todos/repo";
import {
  createNote, deleteNote, getNote, listNotes, noteCounts, onNotesChanged, restoreNote,
  type Note, type NoteCounts, type NoteFilter, type NoteSummary,
} from "./repo";
import { setNotePinned } from "./repo";
import { NotebookPane } from "./NotebookPane";
import { NoteList } from "./NoteList";
import { NoteEditor } from "./NoteEditor";
import s from "./notes.module.css";

const EMPTY_COUNTS: NoteCounts = { all: 0, pinned: 0, unfiled: 0, bySubject: {} };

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
  const [toast, setToast] = useState<{ msg: string; undoId?: string } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const reqId = useRef(0);

  // ---- loading ----------------------------------------------------------------------------------------
  const loadList = useCallback(async () => {
    const id = ++reqId.current;
    const [list, c] = await Promise.all([listNotes(filter, search), noteCounts()]);
    if (id !== reqId.current) return;
    setNotes(list);
    setCounts(c);
    setLoaded(true);
  }, [filter, search]);

  useEffect(() => { loadList().catch(console.error); }, [loadList]);
  useEffect(() => onNotesChanged(() => { loadList().catch(console.error); }), [loadList]);

  useEffect(() => {
    const loadSubjects = () => listSubjects().then(setSubjects).catch(console.error);
    loadSubjects();
    return onTodosChanged(loadSubjects);
  }, []);

  // Restore last note + collapsed state.
  useEffect(() => {
    let alive = true;
    (async () => {
      const [lastId, col] = await Promise.all([getSetting<string | null>("notes.lastId", null), getSetting("notes.collapsed", false)]);
      if (!alive) return;
      setCollapsed(col);
      if (lastId) {
        const n = await getNote(lastId);
        if (alive && n) setCurrent((c) => c ?? n);
      }
    })().catch(console.error);
    return () => { alive = false; };
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // ---- actions ----------------------------------------------------------------------------------------
  const open = useCallback(async (id: string) => {
    if (current?.id === id) return;
    const n = await getNote(id);
    if (!n) return;
    setFocusTitle(false);
    setCurrent(n);
    setSetting("notes.lastId", id).catch(console.error);
  }, [current?.id]);

  const create = useCallback(async () => {
    const n = await createNote({ subjectId: filter.kind === "subject" ? filter.id : null });
    setSearch("");
    setFocusTitle(true);
    setCurrent(n);
    setSetting("notes.lastId", n.id).catch(console.error);
  }, [filter]);

  const showToast = (msg: string, undoId?: string) => {
    window.clearTimeout(toastTimer.current);
    setToast({ msg, undoId });
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  };

  const remove = useCallback(async (id: string) => {
    const idx = notes.findIndex((n) => n.id === id);
    const next = notes[idx + 1] ?? notes[idx - 1] ?? null;
    await deleteNote(id);
    if (next && next.id !== id) {
      const n = await getNote(next.id);
      setCurrent(n);
      setSetting("notes.lastId", n?.id ?? null).catch(console.error);
    } else {
      setCurrent(null);
      setSetting("notes.lastId", null).catch(console.error);
    }
    showToast("Note deleted", id);
  }, [notes]);

  const undoDelete = async (id: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(null);
    await restoreNote(id);
    const n = await getNote(id);
    if (n) { setCurrent(n); setSetting("notes.lastId", id).catch(console.error); }
  };

  const toggleCollapsed = () => {
    setCollapsed((c) => { setSetting("notes.collapsed", !c).catch(console.error); return !c; });
  };

  // Ctrl+N anywhere on this screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        create().catch(console.error);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [create]);

  const empty = loaded && counts.all === 0 && !current;

  return (
    <div className={s.root}>
      <NotebookPane
        collapsed={collapsed}
        subjects={subjects}
        counts={counts}
        filter={filter}
        onFilter={setFilter}
        onToggle={toggleCollapsed}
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

      <AnimatePresence>
        {toast && (
          <motion.div
            key="toast"
            className={s.toast}
            role="status"
            initial={{ opacity: 0, y: 12, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 12, x: "-50%" }}
            transition={{ type: "spring", stiffness: 500, damping: 30 }}
          >
            <span>{toast.msg}</span>
            {toast.undoId && (
              <button type="button" className={s.toastBtn} onClick={() => { undoDelete(toast.undoId!).catch(console.error); }}>Undo</button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
