/** Smaller Today modules: Up next (3 days), In progress (stage 'doing'), Quick note. */
import { CardBody, CardToggle, cardClick, useCardOpen } from "./collapse";
import { useCallback, useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { addDays, format } from "date-fns";
import { ArrowUpRight, CalendarClock, Contrast, CornerDownLeft, NotebookPen } from "lucide-react";
import { ColorDot, cx } from "../../components/ui";
import { useNav } from "../../app/nav";
import { toDateKey } from "../../lib/dates";
import { getSetting, setSetting } from "../../lib/settings";
import type { CalEvent } from "../calendar/events";
import { setTodoDone, type Todo } from "../todos/repo";
import type { TaskData } from "../todos/useTaskData";
import { TaskCard } from "../todos/TaskCard";
import { createNote, getNote, listNotes, onNotesChanged, updateNote, type Note } from "../notes/repo";
import { eventsOnDay } from "./data";
import s from "./Today.module.css";

// ---- Up next -----------------------------------------------------------------------------------------

export function UpNext({ now, data, events, onPreview, style }: {
  now: Date; data: TaskData; events: CalEvent[]; onPreview: (key: string) => void; style?: CSSProperties;
}) {
  const open_upnext = useCardOpen("upnext");
  const { go } = useNav();
  const days = [1, 2, 3].map((n) => {
    const d = addDays(now, n);
    const key = toDateKey(d);
    const tasks = data.tasks.filter((t) => !t.done && t.due_date === key);
    const evs = eventsOnDay(events, d);
    return { d, key, tasks, evs };
  });
  return (
    <section data-collapsed={!open_upnext[0] || undefined} onClick={(e) => cardClick(e, open_upnext)} className={cx(s.card, s.enter)} style={style} aria-label="Up next">
      <div className={s.cardHead} data-card-head>
        <CardToggle isOpen={open_upnext[0]} onToggle={open_upnext[1]}><CalendarClock size={13} aria-hidden /> Up next</CardToggle>
        <span className={cx(s.count, "mono")}>3 days</span>
      </div>
      <CardBody id="upnext" open={open_upnext[0]}>
        <div className={s.upList}>
          {days.map(({ d, key, tasks, evs }, i) => (
            <div key={key} className={s.upDay}>
              <button type="button" className={s.upHead} onClick={() => onPreview(key)} title="Preview this day in the timeline">
                <span className={s.upName}>{i === 0 ? "Tomorrow" : format(d, "EEEE")}</span>
                <span className={cx(s.upDate, "mono")}>{format(d, "MMM d")}</span>
              </button>
              {tasks.length + evs.length === 0 ? (
                <div className={s.upFree}>Free</div>
              ) : (
                <ul className={s.upItems}>
                  {evs.slice(0, 4).map((e) => (
                    <li key={e.id}>
                      <button type="button" className={s.upItem} onClick={() => go("calendar")}>
                        <span className={cx(s.upTime, "mono")}>{e.all_day ? "all day" : format(e.start_at, "H:mm")}</span>
                        <span className={s.upEv} aria-hidden />
                        <span className={s.upTitle}>{e.title || "Untitled"}</span>
                      </button>
                    </li>
                  ))}
                  {tasks.slice(0, 4).map((t) => {
                    const sub = t.subject_id ? data.subjectById[t.subject_id] : undefined;
                    return (
                      <li key={t.id}>
                        <button type="button" className={s.upItem} onClick={() => go("todos")}>
                          <span className={cx(s.upTime, "mono")}>P{t.priority}</span>
                          {sub ? <ColorDot color={sub.color} /> : <span className={s.upTask} aria-hidden />}
                          <span className={s.upTitle}>{t.title}</span>
                        </button>
                      </li>
                    );
                  })}
                  {evs.length + tasks.length > 8 && <li className={s.upMore}>+{evs.length + tasks.length - 8} more</li>}
                </ul>
              )}
            </div>
          ))}
        </div>
      </CardBody>
    </section>
  );
}

// ---- In progress -------------------------------------------------------------------------------------

export function InProgress({ data, tasks, style }: { data: TaskData; tasks: Todo[]; style?: CSSProperties }) {
  const open_doing = useCardOpen("doing");
  const { go } = useNav();
  const shown = tasks.slice(0, 4);
  return (
    <section data-collapsed={!open_doing[0] || undefined} onClick={(e) => cardClick(e, open_doing)} className={cx(s.card, s.enter)} style={style} aria-label="In progress">
      <div className={s.cardHead} data-card-head>
        <CardToggle isOpen={open_doing[0]} onToggle={open_doing[1]}><Contrast size={13} aria-hidden /> In progress</CardToggle>
        <span className={cx(s.count, "mono")}>{tasks.length}</span>
      </div>
      <CardBody id="doing" open={open_doing[0]}>
        {tasks.length === 0 ? (
          <div className={s.emptyInline}>
            <Contrast size={16} aria-hidden />
            <span>Nothing in progress. Use the half-circle on a task to start it.</span>
          </div>
        ) : (
          <div className={s.doingList}>
            {shown.map((t) => <DoingItem key={t.id} task={t} data={data} onOpen={() => go("todos")} />)}
          </div>
        )}
        {tasks.length > shown.length && (
          <button type="button" className={cx(s.linkBtn, s.moreLink)} onClick={() => go("todos")}>+{tasks.length - shown.length} more in Todos</button>
        )}
      </CardBody>
    </section>
  );
}

/** A task in progress plus its next open subtasks (checkable in place). */
function DoingItem({ task, data, onOpen }: { task: Todo; data: TaskData; onOpen: () => void }) {
  const subs = data.subtasks[task.id] ?? [];
  const next = subs.filter((x) => !x.done);
  const done = subs.length - next.length;
  return (
    <div className={s.doingItem}>
      <TaskCard task={task} data={data} showTags onOpen={onOpen} compact />
      {next.length > 0 && (
        <div className={s.steps}>
          <div className={s.stepsHead}>
            <span>Next steps</span>
            <span className="mono">{done}/{subs.length}</span>
          </div>
          <ul className={s.stepList}>
            {next.slice(0, 3).map((st) => (
              <li key={st.id}>
                <button type="button" className={s.step} title="Mark done"
                  onClick={() => void setTodoDone(st.id, true).catch(console.error)}>
                  <span className={s.stepBox} aria-hidden />
                  <span className={s.stepTitle}>{st.title}</span>
                </button>
              </li>
            ))}
            {next.length > 3 && <li className={s.upMore}>+{next.length - 3} more</li>}
          </ul>
        </div>
      )}
    </div>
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
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void save(); }
    if (e.key === "Escape") e.currentTarget.blur();
  };

  return (
    <section data-collapsed={!open_note[0] || undefined} onClick={(e) => cardClick(e, open_note)} className={cx(s.card, s.noteCard, s.enter)} style={style} aria-label="Quick note">
      <div className={s.cardHead} data-card-head>
        <CardToggle isOpen={open_note[0]} onToggle={open_note[1]}><NotebookPen size={13} aria-hidden /> Quick note</CardToggle>
        <button type="button" className={s.linkBtn} onClick={() => void openInNotes()}>Open in Notes <ArrowUpRight size={12} /></button>
      </div>
      <CardBody id="note" open={open_note[0]}>
        <div className={s.noteBox}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} rows={3}
            placeholder="Capture a thought…" aria-label="Quick note" className={s.noteInput} />
          <div className={s.noteBar}>
            <span className={s.noteState} aria-live="polite">
              {state === "saving" ? "Saving…" : state === "saved" ? "Saved to Quick notes" : "Shift+Enter for a new line"}
            </span>
            <button type="button" className={s.noteSave} onClick={() => void save()} disabled={!text.trim()}>
              Save <CornerDownLeft size={12} aria-hidden />
            </button>
          </div>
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
