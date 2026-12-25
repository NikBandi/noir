/** Smaller Today modules: In progress (stage 'doing'), Quick note. */
import { CardBody, CardToggle, cardClick, useCardOpen } from "./collapse";
import { useCallback, useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ColorDot, cx } from "../../components/ui";
import { useNav } from "../../app/nav";
import { contextActions } from "../../app/contextMenu";
import { getSetting, setSetting } from "../../lib/settings";
import { useFocus } from "../focus/FocusContext";
import { setTodoDone, type Todo } from "../todos/repo";
import type { TaskData } from "../todos/useTaskData";
import { PriorityBars, taskContextItems } from "../todos/TaskCard";
import { StageActions } from "../todos/StageActions";
import { usePendingDone } from "../todos/completing";
import { createNote, getNote, listNotes, onNotesChanged, updateNote, type Note } from "../notes/repo";
import s from "./Today.module.css";

// ---- In progress -------------------------------------------------------------------------------------

export function InProgress({ data, tasks, style }: { data: TaskData; tasks: Todo[]; style?: CSSProperties }) {
  const open_doing = useCardOpen("doing");
  const { go } = useNav();
  const shown = tasks.slice(0, 4);
  return (
    <section data-collapsed={!open_doing[0] || undefined} onClick={(e) => cardClick(e, open_doing)} className={cx(s.card)} style={style} aria-label="In progress">
      <div className={s.cardHead} data-card-head>
        <CardToggle isOpen={open_doing[0]} onToggle={open_doing[1]}>In progress</CardToggle>
        {tasks.length > 0 && <span className={s.count}>{tasks.length}</span>}
      </div>
      <CardBody id="doing" open={open_doing[0]}>
        {tasks.length === 0 ? (
          <p className={s.emptyInline}>Nothing in progress. Use the half-circle on a task to start it.</p>
        ) : (
          <ul className={s.doingList}>
            {shown.map((t) => <DoingItem key={t.id} task={t} data={data} onOpen={() => go("todos")} />)}
          </ul>
        )}
        {tasks.length > shown.length && (
          <button type="button" className={cx(s.linkBtn, s.moreLink)} onClick={() => go("todos")}>+{tasks.length - shown.length} more in Todos</button>
        )}
      </CardBody>
    </section>
  );
}

/** A task in progress as a row (same vocabulary as Today's tasks), plus its next open subtasks, checkable in place. */
function DoingItem({ task, data, onOpen }: { task: Todo; data: TaskData; onOpen: () => void }) {
  const { lockIn } = useFocus();
  const completing = usePendingDone(task.id);
  const subject = task.subject_id ? data.subjectById[task.subject_id] : undefined;
  const subs = data.subtasks[task.id] ?? [];
  const next = subs.filter((x) => !x.done);
  return (
    <li>
      <div className={s.taskRow} {...contextActions(() => taskContextItems(task, { onOpen, lockIn }))}>
        <PriorityBars priority={task.priority} />
        <button type="button" className={s.doingTitle} onClick={onOpen} title={`Open "${task.title}" in Todos`}>
          <span className="m-strike" data-done={task.done || completing}>{task.title}</span>
        </button>
        {subject && (
          <span className={s.doingSubject} title={subject.name}>
            <ColorDot color={subject.color} />
            <span>{subject.name}</span>
          </span>
        )}
        {subs.length > 0 && (
          <span className={s.taskMeta} title={`${subs.length - next.length} of ${subs.length} subtasks done`}>
            {subs.length - next.length}/{subs.length}
          </span>
        )}
        <span className={s.rowTools}><StageActions task={task} size="sm" /></span>
      </div>
      {next.length > 0 && (
        <ul className={s.steps} aria-label={`Next steps for ${task.title}`}>
          {next.slice(0, 3).map((st) => (
            <li key={st.id}>
              <button type="button" className={s.step} title="Mark done"
                onClick={() => void setTodoDone(st.id, true).catch(console.error)}>
                <span className={s.stepBox} aria-hidden />
                <span className={s.stepTitle}>{st.title}</span>
              </button>
            </li>
          ))}
          {next.length > 3 && <li className={s.stepMore}>{next.length - 3} more</li>}
        </ul>
      )}
    </li>
  );
}

// ---- Quick note --------------------------------------------------------------------------------------

const QUICK_KEY = "today.quickNoteId";
const QUICK_TITLE = "Quick notes";

/** The "Quick notes" note, if it exists (by remembered id, then by title). */
async function findQuickNote(): Promise<Note | null> {
  const id = await getSetting<string | null>(QUICK_KEY, null);
  if (id) { const n = await getNote(id); if (n) return n; }
  const hit = (await listNotes({ kind: "all" }, QUICK_TITLE)).find((n) => n.title === QUICK_TITLE);
  if (!hit) return null;
  await setSetting(QUICK_KEY, hit.id);
  return getNote(hit.id);
}

async function ensureQuickNote(): Promise<Note> {
  const found = await findQuickNote();
  if (found) return found;
  const n = await createNote({ title: QUICK_TITLE });
  await setSetting(QUICK_KEY, n.id);
  return n;
}

type Block = { type: string; content?: unknown[] };

/** Append lines as paragraphs to the note's TipTap document (legacy plain text is converted). */
async function appendToQuickNote(text: string): Promise<void> {
  const note = await ensureQuickNote();
  let doc: { type: "doc"; content: Block[] } = { type: "doc", content: [] };
  if (note.content) {
    try {
      const parsed = JSON.parse(note.content);
      if (parsed?.type === "doc") doc = { type: "doc", content: Array.isArray(parsed.content) ? parsed.content : [] };
      else throw new Error("not a doc");
    } catch {
      doc.content = note.content.split("\n").map((l) => ({ type: "paragraph", content: l ? [{ type: "text", text: l }] : [] }));
    }
  }
  // Drop a trailing empty paragraph so captures don't drift apart.
  const last = doc.content[doc.content.length - 1];
  if (last && last.type === "paragraph" && !(last.content?.length)) doc.content.pop();
  for (const line of text.split("\n")) doc.content.push({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] });
  const plain = [note.plain_text.replace(/\n+$/, ""), text].filter(Boolean).join("\n");
  await updateNote(note.id, { content: JSON.stringify(doc), plain_text: plain });
}

export function QuickNote({ style }: { style?: CSSProperties }) {
  const open_note = useCardOpen("note");
  const { go } = useNav();
  const [text, setText] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");

  const refresh = useCallback(async () => {
    const n = await findQuickNote();
    const lines = (n?.plain_text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    setRecent(lines.slice(-4).reverse());
  }, []);

  useEffect(() => {
    refresh().catch(console.error);
    return onNotesChanged(() => void refresh().catch(console.error));
  }, [refresh]);

  useEffect(() => {
    if (state !== "saved") return;
    const t = window.setTimeout(() => setState("idle"), 1400);
    return () => window.clearTimeout(t);
  }, [state]);

  const save = async () => {
    const v = text.trim();
    if (!v || state === "saving") return;
    setState("saving");
    try { await appendToQuickNote(v); setText(""); setState("saved"); } catch (e) { console.error(e); setState("idle"); }
  };

  const openInNotes = async () => {
    try {
      const n = await ensureQuickNote();
      await setSetting("notes.lastId", n.id);
      go("notes");
    } catch (e) { console.error(e); }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return; // Enter that confirms an IME composition is not a submit
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void save(); }
    if (e.key === "Escape") e.currentTarget.blur();
  };

  return (
    <section data-collapsed={!open_note[0] || undefined} onClick={(e) => cardClick(e, open_note)} className={s.card} style={style} aria-label="Quick note">
      <div className={s.cardHead} data-card-head>
        <CardToggle isOpen={open_note[0]} onToggle={open_note[1]}>Quick note</CardToggle>
        <button type="button" className={s.linkBtn} onClick={() => void openInNotes()}>Open in Notes</button>
      </div>
      <CardBody id="note" open={open_note[0]}>
        <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} rows={2}
          placeholder="Add to Quick notes…" aria-label="Quick note" aria-describedby="quick-note-state" className={s.noteInput} />
        {/* Always one line tall, so the hint coming and going never moves the cards below. */}
        <div id="quick-note-state" className={s.noteState} aria-live="polite">
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved to Quick notes" : text.trim() ? "Enter to save, Shift+Enter for a new line" : ""}
        </div>
        {recent.length > 0 && (
          <ul className={s.noteRecent} aria-label="Recent quick notes">
            {recent.map((l, i) => <li key={`${i}-${l}`}>{l}</li>)}
          </ul>
        )}
      </CardBody>
    </section>
  );
}
