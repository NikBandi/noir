/** Subtask checklist: Enter adds (and stays ready for the next), check, rename inline, × deletes. Done ones sink. */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useReduceMotion, useScreenSettled } from "../../lib/motion";
import { X } from "lucide-react";
import { Checkbox, cx } from "../../components/ui";
import { createTodo, deleteTodo, setTodoDone, updateTodo, type Todo } from "./repo";
import { useSettle } from "./useSettle";
import { sfx } from "../../lib/sfx";
import { spring } from "../../lib/motion";
import s from "./DetailPanel.module.css";

export function DetailSubtasks({ task, subtasks }: { task: Todo; subtasks: Todo[] }) {
  const reduce = useReduceMotion();
  const settled = useScreenSettled();
  const [draft, setDraft] = useState("");
  const { settling, hold } = useSettle();
  // Done ones sink, but a just-checked one waits a beat so its tick and strike can draw first.
  const sunk = (t: Todo) => Number(t.done && !settling.has(t.id));
  const sorted = [...subtasks].sort((a, b) => sunk(a) - sunk(b) || a.sort_order - b.sort_order);
  const toggle = (t: Todo, v: boolean) => {
    if (v) { hold(t.id); sfx("tick"); }
    void setTodoDone(t.id, v);
  };
  const done = subtasks.filter((t) => t.done).length;

  const add = async () => {
    const title = draft.trim();
    if (!title) return;
    try {
      await createTodo({ title, parentId: task.id });
      setDraft((cur) => (cur.trim() === title ? "" : cur)); // clear only once saved, so a failed add keeps the text
      sfx("pop");
    } catch (e) {
      console.error("Add subtask failed", e);
    }
  };

  return (
    <section className={s.section}>
      <h3 className={s.sectionTitle}>
        Subtasks {subtasks.length > 0 && <span className={cx(s.count, "num")}>{done}/{subtasks.length}</span>}
      </h3>
      <ul className={s.subList}>
        <AnimatePresence initial={false}>
          {sorted.map((t) => (
            <motion.li key={t.id} layout={settled && !reduce} className={s.subItem}
              initial={reduce ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              transition={reduce ? { duration: 0.15 } : spring.default}>
              <SubtaskRow t={t} onToggle={toggle} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      <div className={s.subAdd}>
        <span className={s.subPlaceholder} aria-hidden />
        <input className={s.subInput} value={draft} placeholder="Add a subtask" aria-label="Add a subtask"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); void add(); }
            else if (e.key === "Escape") { e.preventDefault(); setDraft(""); e.currentTarget.blur(); }
          }} />
      </div>
    </section>
  );
}

function SubtaskRow({ t, onToggle }: { t: Todo; onToggle: (t: Todo, done: boolean) => void }) {
  const [title, setTitle] = useState(t.title);
  const ref = useRef<HTMLInputElement>(null);
  /** Escape blurs synchronously, before the reverted title renders: skip that blur's save. */
  const cancelled = useRef(false);
  useEffect(() => { setTitle(t.title); }, [t.title]);
  const save = () => {
    if (cancelled.current) { cancelled.current = false; return; }
    const v = title.trim();
    if (!v) setTitle(t.title);
    else if (v !== t.title) void updateTodo(t.id, { title: v });
  };
  return (
    <>
      <Checkbox checked={t.done} onChange={(v) => onToggle(t, v)} label={t.done ? `Mark ${t.title} not done` : `Complete ${t.title}`} />
      <span className={s.subTitleWrap}>
      <input ref={ref} className={cx(s.subTitle, t.done && s.subDone)} value={title} aria-label="Subtask title"
        onChange={(e) => setTitle(e.target.value)} onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); ref.current?.blur(); }
          else if (e.key === "Escape") { e.preventDefault(); cancelled.current = true; setTitle(t.title); ref.current?.blur(); }
        }} />
        {/* An input can't draw its own strike-through, so a transparent copy of the text carries it. */}
        <span className={s.subStrike} aria-hidden><span className="m-strike" data-done={t.done}>{title}</span></span>
      </span>
      <button type="button" className={s.subX} aria-label={`Delete subtask ${t.title}`} onClick={() => { sfx("whoosh"); void deleteTodo(t.id); }}><X size={13} /></button>
    </>
  );
}
