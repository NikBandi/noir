/** Subtask checklist: Enter adds (and stays ready for the next), check, rename inline, × deletes. Done ones sink. */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import { X } from "lucide-react";
import { Checkbox, cx } from "../../components/ui";
import { createTodo, deleteTodo, setTodoDone, updateTodo, type Todo } from "./repo";
import s from "./DetailPanel.module.css";

export function DetailSubtasks({ task, subtasks }: { task: Todo; subtasks: Todo[] }) {
  const reduce = useReduceMotion();
  const [draft, setDraft] = useState("");
  const sorted = [...subtasks].sort((a, b) => Number(a.done) - Number(b.done) || a.sort_order - b.sort_order);
  const done = subtasks.filter((t) => t.done).length;

  const add = async () => {
    const title = draft.trim();
    if (!title) return;
    setDraft("");
    await createTodo({ title, parentId: task.id });
  };

  return (
    <section className={s.section}>
      <h3 className={s.sectionTitle}>
        Subtasks {subtasks.length > 0 && <span className={cx(s.count, "mono")}>{done}/{subtasks.length}</span>}
      </h3>
      <ul className={s.subList}>
        <AnimatePresence initial={false}>
          {sorted.map((t) => (
            <motion.li key={t.id} layout={!reduce} className={s.subItem}
              initial={reduce ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}>
              <SubtaskRow t={t} />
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

function SubtaskRow({ t }: { t: Todo }) {
  const [title, setTitle] = useState(t.title);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { setTitle(t.title); }, [t.title]);
  const save = () => {
    const v = title.trim();
    if (!v) setTitle(t.title);
    else if (v !== t.title) void updateTodo(t.id, { title: v });
  };
  return (
    <>
      <Checkbox checked={t.done} onChange={(v) => void setTodoDone(t.id, v)} label={t.done ? `Mark ${t.title} not done` : `Complete ${t.title}`} />
      <input ref={ref} className={cx(s.subTitle, t.done && s.subDone)} value={title} aria-label="Subtask title"
        onChange={(e) => setTitle(e.target.value)} onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); ref.current?.blur(); }
          else if (e.key === "Escape") { e.preventDefault(); setTitle(t.title); ref.current?.blur(); }
        }} />
      <button type="button" className={s.subX} aria-label={`Delete subtask ${t.title}`} onClick={() => void deleteTodo(t.id)}><X size={13} /></button>
    </>
  );
}
