/**
 * Pane 3: an Obsidian-style live-preview page: inline title, quiet meta row, borderless TipTap body
 * in a readable centered column. Autosaves on a 400ms debounce; flushes on switch/unmount.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { EditorContent, useEditor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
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
import { Folding } from "./folding";
import { useEditorCaret } from "../../components/caret";
import { MetaRow } from "./MetaRow";
import { cx } from "../../components/ui";
import s from "./editor.module.css";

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
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4] },
    // StarterKit v3 bundles Link; configure it here rather than registering it twice.
    link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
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
  const [todoId, setTodoId] = useState(note.todo_id);
  const [updatedAt, setUpdatedAt] = useState(note.updated_at);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [linkOpen, setLinkOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  const pending = useRef<NotePatch>({});
  const timer = useRef<number | undefined>(undefined);
  const savedTimer = useRef<number | undefined>(undefined);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  // ---- autosave ---------------------------------------------------------------------------------------
  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = {};
    if (!Object.keys(patch).length) return;
    try {
      const t = await updateNote(note.id, patch);
      if (t) setUpdatedAt(t);
      setSaveState("saved");
      window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaveState("idle"), 1600);
    } catch (err) {
      console.error(err);
      pending.current = { ...patch, ...pending.current };
      setSaveState("idle");
    }
  }, [note.id]);

  const queue = useCallback((patch: NotePatch) => {
    Object.assign(pending.current, patch);
    setSaveState("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { flush().catch(console.error); }, SAVE_DELAY);
  }, [flush]);

  /** Meta changes save immediately. */
  const saveNow = useCallback((patch: NotePatch) => {
    Object.assign(pending.current, patch);
    flush().catch(console.error);
  }, [flush]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => {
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
    },
    onUpdate: ({ editor: ed }) => {
      queueRef.current({ content: JSON.stringify(ed.getJSON()), plain_text: ed.getText({ blockSeparator: "\n" }) });
    },
  });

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

  const slash = useSlashMenu(editor);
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

  const focusBody = (where: "start" | "end") => editor.commands.focus(where);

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
        raised={scrolled}
        trailing={
          <>
            <span className={cx(s.saved, saveState !== "idle" && s.savedOn)} aria-live="polite">
              {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : ""}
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
