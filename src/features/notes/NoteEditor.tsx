/**
 * Pane 3: an Obsidian-style live-preview page: inline title, quiet meta row, borderless TipTap body
 * in a readable centered column. Autosaves on a 400ms debounce; flushes on switch/unmount.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { EditorContent, useEditor, type JSONContent } from "@tiptap/react";
import { Placeholder } from "@tiptap/extension-placeholder";
import { Selection } from "@tiptap/pm/state";
import { BookPlus, EyeOff, SpellCheck2 } from "lucide-react";
import type { Subject } from "../todos/subjects";
import { separator, useContextMenuProvider, type MenuItem } from "../../app/contextMenu";
import { updateNote, type Folder, type Note, type NotePatch } from "./repo";
import { folderPath } from "./folders";
import { addToDictionary, ignoreWord, loadSpellSettings, suggest } from "./spell";
import { Spellcheck, misspelledAt, replaceWord } from "./spellExtension";
import { SpellMenu, Toolbar } from "./Toolbar";
import { useSlashMenu } from "./SlashMenu";
import { useSelectionBubble } from "./SelectionBubble";
import { MarkdownExtras, TabKeys } from "./extensions";
import { richExtensions } from "./formatting";
import { Folding, isFoldOnly, visibleEnd } from "./folding";
import { insertSavedMedia, isMediaFile, saveMediaFile } from "./media";
import { ImageCropModal } from "./ImageCropModal";
import { useEditorCaret } from "../../components/caret";
import { MetaRow } from "./MetaRow";
import { cx } from "../../components/ui";
import s from "./editor.module.css";
import { registerQuitGuard } from "../../lib/quitGuard";

let openNoteFlush: (() => Promise<void>) | null = null;
/** Save the open note's unsaved edits now (no-op when no note is open). */
export function flushOpenNote(): Promise<void> { return openNoteFlush ? openNoteFlush() : Promise.resolve(); }

const SAVE_DELAY = 400;

function parseContent(raw: string): JSONContent | string {
  if (!raw) return "";
  try {
    const doc = JSON.parse(raw) as JSONContent;
    if (doc && doc.type === "doc") return doc;
  } catch { /* fall through: legacy plain text */ }
  return {
    type: "doc",
    content: raw.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] })),
  };
}

const extensions = [
  ...richExtensions(),
  MarkdownExtras,
  TabKeys,
  Folding,
  Spellcheck,
  Placeholder.configure({
    // Only the empty first line gets a hint, whether or not the caret is there.
    showOnlyCurrent: false,
    placeholder: ({ node, pos }) =>
      pos !== 0 ? "" : node.type.name === "heading" ? `Heading ${node.attrs.level as number}` : "Start writing, or type / for commands",
  }),
];

type SaveState = "idle" | "saving" | "saved";

export function NoteEditor({ note, subjects, folders, folderId, onOpenFolder, autoFocusTitle, onDelete }: {
  note: Note;
  subjects: Subject[];
  folders: Folder[];
  /** The note's current folder (it can be moved while open). */
  folderId: string | null;
  /** Breadcrumb click: show that folder (null = all notes). */
  onOpenFolder: (id: string | null) => void;
  autoFocusTitle: boolean;
  onDelete: (id: string) => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [subjectId, setSubjectId] = useState(note.subject_id);
  const [pinned, setPinned] = useState(note.pinned);
  // The list's pin toggle hands us a fresh `note` with the new value.
  useEffect(() => { setPinned(note.pinned); }, [note]);
  const [todoId, setTodoId] = useState(note.todo_id);
  const [updatedAt, setUpdatedAt] = useState(note.updated_at);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [linkOpen, setLinkOpen] = useState(false);
  const [embedOpen, setEmbedOpen] = useState(false);
  const [cropTarget, setCropTarget] = useState<{ pos: number; src: string } | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const showMediaNotice = useCallback((msg: string) => {
    setMediaNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setMediaNotice(null), 3200);
  }, []);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const [scrolled, setScrolled] = useState(false);

  const pending = useRef<NotePatch>({});
  const timer = useRef<number | undefined>(undefined);
  const savedTimer = useRef<number | undefined>(undefined);
  /** The body changed since the last save; it's serialized lazily in `flush`, not on every keystroke. */
  const bodyDirty = useRef(false);
  /** Some unsaved change is a real edit (not just folding), so the save bumps `updated_at`. */
  const touched = useRef(false);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  // ---- autosave ---------------------------------------------------------------------------------------
  const retryDelay = useRef(0);
  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const ed = editorRef.current;
    if (bodyDirty.current && ed) {
      bodyDirty.current = false;
      pending.current.content = JSON.stringify(ed.getJSON());
      pending.current.plain_text = ed.getText({ blockSeparator: "\n" });
    }
    const patch = pending.current;
    const touch = touched.current;
    pending.current = {};
    touched.current = false;
    if (!Object.keys(patch).length) return;
    try {
      const t = await updateNote(note.id, patch, { touch });
      if (t) setUpdatedAt(t);
      if (touch) {
        setSaveState("saved");
        window.clearTimeout(savedTimer.current);
        savedTimer.current = window.setTimeout(() => setSaveState("idle"), 1600);
      }
    } catch (err) {
      console.error(err);
      pending.current = { ...patch, ...pending.current };
      touched.current ||= touch;
      setSaveState("idle");
      // Retry with backoff (1s, 2s, 4s … 30s) so the put-back edits don't wait for the next keystroke.
      retryDelay.current = Math.min(30_000, retryDelay.current ? retryDelay.current * 2 : 1000);
      window.clearTimeout(timer.current);
      // Not after the editor closed: its final flush already tried, and a retry loop would outlive it.
      if (!closed.current) timer.current = window.setTimeout(() => { flushRef.current().catch(console.error); }, retryDelay.current);
      return;
    }
    retryDelay.current = 0;
  }, [note.id]);

  const queue = useCallback((patch: NotePatch, touch = true) => {
    Object.assign(pending.current, patch);
    if (touch) { touched.current = true; setSaveState("saving"); }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { flush().catch(console.error); }, SAVE_DELAY);
  }, [flush]);

  /** Meta changes save immediately. */
  const saveNow = useCallback((patch: NotePatch) => {
    Object.assign(pending.current, patch);
    touched.current = true;
    flush().catch(console.error);
  }, [flush]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  // Others can make the open note save now: a rename from the tree reloads it, and quitting must not cut a
  // save off mid-debounce (the window-close handler's write isn't awaited).
  useEffect(() => {
    const f = () => flushRef.current();
    openNoteFlush = f;
    const off = registerQuitGuard(async () => { await f().catch(console.error); return true; });
    return () => { if (openNoteFlush === f) openNoteFlush = null; off(); };
  }, []);
  const closed = useRef(false);
  useEffect(() => () => {
    closed.current = true;
    window.clearTimeout(savedTimer.current);
    flushRef.current().catch(console.error);
  }, []);
  // Flush if the window is closed or hidden mid-debounce.
  useEffect(() => {
    const onHide = () => { flushRef.current().catch(console.error); };
    window.addEventListener("beforeunload", onHide);
    window.addEventListener("blur", onHide);
    return () => { window.removeEventListener("beforeunload", onHide); window.removeEventListener("blur", onHide); };
  }, []);

  // ---- editor -----------------------------------------------------------------------------------------
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const keyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);

  const editor = useEditor({
    extensions,
    content: parseContent(note.content),
    editorProps: {
      // Our own checker underlines (spellExtension); WebView2's would double up.
      attributes: { class: s.prose, spellcheck: "false", "aria-label": "Note body" },
      handleKeyDown: (_view, event) => keyRef.current(event),
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter(isMediaFile);
        if (!files.length) return false;
        event.preventDefault();
        const ed = editorRef.current;
        if (!ed) return true;
        Promise.all(files.map(saveMediaFile))
          .then((list) => { for (const saved of list) insertSavedMedia(ed, saved); })
          .catch((err) => showMediaNotice(err instanceof Error ? err.message : String(err)));
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []).filter(isMediaFile);
        if (!files.length) return false;
        event.preventDefault();
        const ed = editorRef.current;
        if (!ed) return true;
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        Promise.all(files.map(saveMediaFile))
          .then((list) => {
            list.forEach((saved, i) => insertSavedMedia(ed, saved, i === 0 ? coords?.pos : undefined));
          })
          .catch((err) => showMediaNotice(err instanceof Error ? err.message : String(err)));
        return true;
      },
    },
    onUpdate: ({ transaction, appendedTransactions }) => {
      bodyDirty.current = true;
      // Folding is saved (it's in the doc) but isn't an edit.
      queueRef.current({}, !isFoldOnly([transaction, ...appendedTransactions]));
    },
  });
  editorRef.current = editor;

  useEditorCaret(editor, "[data-note-scroll]");

  useEffect(() => { loadSpellSettings().catch(console.error); }, []);

  // Right-click on an underlined word: suggestions, Add to dictionary, Ignore.
  useContextMenuProvider(wrapRef, async (e): Promise<MenuItem[]> => {
    if (!(e.target instanceof Node) || !editor.view.dom.contains(e.target)) return [];
    const keyboard = e.clientX === 0 && e.clientY === 0;
    const pos = keyboard ? editor.state.selection.from : editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
    if (pos === undefined) return [];
    const w = misspelledAt(editor, pos);
    if (!w) return [];
    const list = await suggest(w.word);
    return [
      ...(list.length
        ? list.map((sug, i): MenuItem => ({ label: sug, icon: i === 0 ? <SpellCheck2 /> : undefined, onSelect: () => replaceWord(editor, w, sug) }))
        : [{ label: "No suggestions", disabled: true }]),
      separator,
      { label: "Add to dictionary", icon: <BookPlus />, onSelect: () => addToDictionary(w.word) },
      { label: "Ignore", icon: <EyeOff />, onSelect: () => ignoreWord(w.word) },
    ];
  });

  // Listen for "Crop" clicks inside noteImage NodeViews.
  useEffect(() => {
    const root = wrapRef.current;
    if (!root) return;
    const onCrop = (e: Event) => {
      const detail = (e as CustomEvent<{ pos: number; src: string }>).detail;
      if (detail && detail.src) setCropTarget(detail);
    };
    root.addEventListener("noir:crop-image", onCrop);
    return () => root.removeEventListener("noir:crop-image", onCrop);
  }, []);

  const slash = useSlashMenu(editor, {
    onEmbed: () => setEmbedOpen(true),
    onError: showMediaNotice,
  });
  const bubble = useSelectionBubble(editor);

  const focusTitleEnd = () => {
    const el = titleRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  };

  keyRef.current = (e) => {
    if (slash.onKeyDown(e) || bubble.onKeyDown(e)) return true;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      setLinkOpen(true);
      return true;
    }
    // ArrowUp on the first line of the body goes back up into the title.
    if (e.key === "ArrowUp" && !mod && !e.shiftKey && !e.altKey) {
      const { selection, doc } = editor.state;
      if (selection.empty && selection.$from.start() === Selection.atStart(doc).$from.start() && editor.view.endOfTextblock("up")) {
        focusTitleEnd();
        return true;
      }
    }
    return false;
  };

  useEffect(() => {
    if (autoFocusTitle) titleRef.current?.focus();
  }, [autoFocusTitle]);

  // The title is a wrapping textarea that grows with its text.
  const fitTitle = useCallback(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, []);
  useLayoutEffect(fitTitle, [title, fitTitle]);
  useEffect(() => {
    const host = titleRef.current?.parentElement;
    if (!host) return;
    const ro = new ResizeObserver(fitTitle);
    ro.observe(host);
    return () => ro.disconnect();
  }, [fitTitle]);

  // "end" is the end of the last visible line, never inside folded content (which would unfold it).
  const focusBody = (where: "start" | "end") => editor.commands.focus(where === "end" ? visibleEnd(editor.state) : where);

  /** Clicks on empty canvas (margins, the space below the text) land the caret like Obsidian does. */
  const onCanvasDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !(e.target as HTMLElement).hasAttribute("data-canvas")) return;
    const prose = editor.view.dom.getBoundingClientRect();
    if (e.clientY < prose.top) return;
    e.preventDefault();
    if (e.clientY >= prose.bottom) { focusBody("end"); return; }
    const hit = editor.view.posAtCoords({ left: Math.min(Math.max(e.clientX, prose.left + 1), prose.right - 1), top: e.clientY });
    if (!hit) { focusBody("end"); return; }
    editor.chain().focus().command(({ tr }) => { tr.setSelection(Selection.near(tr.doc.resolve(hit.pos))); return true; }).run();
  };

  return (
    <div ref={wrapRef} className={s.wrap} data-note-editor>
      <Toolbar
        editor={editor}
        linkOpen={linkOpen}
        setLinkOpen={setLinkOpen}
        embedOpen={embedOpen}
        setEmbedOpen={setEmbedOpen}
        onMediaError={showMediaNotice}
        raised={scrolled}
        trailing={
          <>
            <span className={cx(s.saved, saveState === "saving" && s.savedOn, saveState === "saved" && s.savedDone)}
              title={saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : undefined}>
              <span className={s.srOnly} aria-live="polite">{saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : ""}</span>
            </span>
            <SpellMenu />
          </>
        }
      />
      <div
        className={s.scroll}
        data-canvas
        data-note-scroll
        onMouseDown={onCanvasDown}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}
      >
        <div className={s.column} data-canvas>
          <Breadcrumb folders={folders} folderId={folderId} title={title} onOpenFolder={onOpenFolder} />
          <textarea
            ref={titleRef}
            className={s.title}
            rows={1}
            placeholder="Untitled"
            value={title}
            aria-label="Note title"
            onChange={(e) => {
              const v = e.target.value.replace(/[\r\n]+/g, " ");
              setTitle(v);
              queue({ title: v });
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              const el = e.currentTarget;
              const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
              if (e.key === "Enter" || (e.key === "ArrowDown" && atEnd && !e.shiftKey)) {
                e.preventDefault();
                focusBody("start");
              }
            }}
          />
          <MetaRow
            subjects={subjects}
            subjectId={subjectId}
            onSubject={(id) => { setSubjectId(id); saveNow({ subject_id: id }); }}
            pinned={pinned}
            onPinned={(p) => { setPinned(p); saveNow({ pinned: p }); }}
            todoId={todoId}
            onTodo={(id) => { setTodoId(id); saveNow({ todo_id: id }); }}
            updatedAt={updatedAt}
            onDelete={() => { flush().finally(() => onDelete(note.id)); }}
          />
          <EditorContent editor={editor} className={s.body} />
          <div className={s.tail} data-canvas aria-hidden />
        </div>
      </div>
      {slash.node}
      {bubble.node}
      {cropTarget && (
        <ImageCropModal
          src={cropTarget.src}
          onClose={() => setCropTarget(null)}
          onApply={(newPath) => {
            const ed = editorRef.current;
            if (ed) {
              const node = ed.state.doc.nodeAt(cropTarget.pos);
              if (node && node.type.name === "noteImage") {
                ed.view.dispatch(ed.state.tr.setNodeMarkup(cropTarget.pos, undefined, { ...node.attrs, src: newPath }));
              }
            }
            setCropTarget(null);
          }}
        />
      )}
      {mediaNotice && <div className={s.mediaNotice} role="status">{mediaNotice}</div>}
    </div>
  );
}

/** "Work / Projects / Note title" above the title, like Obsidian's view header. */
function Breadcrumb({ folders, folderId, title, onOpenFolder }: {
  folders: Folder[];
  folderId: string | null;
  title: string;
  onOpenFolder: (id: string | null) => void;
}) {
  const path = folderPath(folders, folderId);
  return (
    <nav className={s.crumbs} aria-label="Note location">
      {path.map((f) => (
        <span key={f.id} className={s.crumb}>
          <button type="button" className={s.crumbBtn} onClick={() => onOpenFolder(f.id)}>{f.name}</button>
          <span className={s.crumbSep} aria-hidden>/</span>
        </span>
      ))}
      <span className={cx(s.crumbCurrent, !title && s.crumbUntitled)} aria-current="page">{title || "Untitled"}</span>
    </nav>
  );
}
