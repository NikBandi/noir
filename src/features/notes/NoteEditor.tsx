/** Pane 3: title, meta row, TipTap editor. Autosaves on a 400ms debounce; flushes on switch/unmount. */
import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extension-placeholder";
import type { Subject } from "../todos/subjects";
import { updateNote, type Note, type NotePatch } from "./repo";
import { Toolbar } from "./Toolbar";
import { useSlashMenu } from "./SlashMenu";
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
    heading: { levels: [1, 2, 3] },
    // StarterKit v3 bundles Link; configure it here rather than registering it twice.
    link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Placeholder.configure({
    placeholder: ({ node }) => (node.type.name === "heading" ? `Heading ${node.attrs.level as number}` : "Type '/' for commands…"),
  }),
];

type SaveState = "idle" | "saving" | "saved";

export function NoteEditor({ note, subjects, autoFocusTitle, onDelete }: {
  note: Note;
  subjects: Subject[];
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

  const pending = useRef<NotePatch>({});
  const timer = useRef<number | undefined>(undefined);
  const savedTimer = useRef<number | undefined>(undefined);
  const titleRef = useRef<HTMLInputElement>(null);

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
      attributes: { class: s.prose, spellcheck: "true", "aria-label": "Note body" },
      handleKeyDown: (_view, event) => keyRef.current(event),
    },
    onUpdate: ({ editor: ed }) => {
      queueRef.current({ content: JSON.stringify(ed.getJSON()), plain_text: ed.getText({ blockSeparator: "\n" }) });
    },
  });

  const slash = useSlashMenu(editor);

  keyRef.current = (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      setLinkOpen(true);
      return true;
    }
    return slash.onKeyDown(e);
  };

  useEffect(() => {
    if (autoFocusTitle) titleRef.current?.focus();
  }, [autoFocusTitle]);

  const focusBody = (where: "start" | "end") => editor.commands.focus(where);

  return (
    <div className={s.wrap} data-note-editor>
      <Toolbar
        editor={editor}
        linkOpen={linkOpen}
        setLinkOpen={setLinkOpen}
        trailing={
          <span className={cx(s.saved, saveState !== "idle" && s.savedOn)} aria-live="polite">
            {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : ""}
          </span>
        }
      />
      <div
        className={s.scroll}
        onMouseDown={(e) => {
          // Clicking the empty canvas below the text puts the caret at the end.
          if (e.target === e.currentTarget) { e.preventDefault(); focusBody("end"); }
        }}
      >
        <div className={s.column}>
          <input
            ref={titleRef}
            className={s.title}
            placeholder="Untitled"
            value={title}
            aria-label="Note title"
            onChange={(e) => { setTitle(e.target.value); queue({ title: e.target.value }); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); focusBody("start"); }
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
          <div className={s.tail} onMouseDown={(e) => { e.preventDefault(); focusBody("end"); }} />
        </div>
      </div>
      {slash.node}
    </div>
  );
}
