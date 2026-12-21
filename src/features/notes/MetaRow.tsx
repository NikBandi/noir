/** Under the title: subject, pin, linked task, edited time, delete. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Link2, MoreHorizontal, Pin, Search, Trash2, X } from "lucide-react";
import { Chip, ColorDot, cx } from "../../components/ui";
import type { Subject } from "../todos/subjects";
import { listTodos, onTodosChanged, type Todo } from "../todos/repo";
import { Popover } from "./Popover";
import { relativeDate } from "./text";
import s from "./editor.module.css";

export function MetaRow({ subjects, subjectId, onSubject, pinned, onPinned, todoId, onTodo, updatedAt, onDelete }: {
  subjects: Subject[];
  subjectId: string | null;
  onSubject: (id: string | null) => void;
  pinned: boolean;
  onPinned: (p: boolean) => void;
  todoId: string | null;
  onTodo: (id: string | null) => void;
  updatedAt: number;
  onDelete: () => void;
}) {
  const [subOpen, setSubOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [, setTick] = useState(0);

  useEffect(() => {
    const load = () => listTodos().then(setTodos).catch(console.error);
    load();
    const off = onTodosChanged(load);
    const iv = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => { off(); window.clearInterval(iv); };
  }, []);

  const subject = subjects.find((x) => x.id === subjectId) ?? null;
  const linked = todos.find((t) => t.id === todoId) ?? null;
  const linkedSubject = linked?.subject_id ? subjects.find((x) => x.id === linked.subject_id) : undefined;

  return (
    <div className={s.meta}>
      <Popover
        open={subOpen}
        onClose={() => setSubOpen(false)}
        trigger={
          <button type="button" className={s.metaBtn} aria-haspopup="menu" aria-expanded={subOpen} onClick={() => setSubOpen((o) => !o)}>
            {subject ? <ColorDot color={subject.color} /> : <span className={s.dotEmpty} />}
            <span className={s.metaLabel}>{subject?.name ?? "No subject"}</span>
            <ChevronDown size={13} className={s.metaChevron} />
          </button>
        }
      >
        <MenuItem active={!subjectId} onClick={() => { onSubject(null); setSubOpen(false); }}>
          <span className={s.dotEmpty} /> No subject
        </MenuItem>
        {subjects.map((sub) => (
          <MenuItem key={sub.id} active={sub.id === subjectId} onClick={() => { onSubject(sub.id); setSubOpen(false); }}>
            <ColorDot color={sub.color} /> {sub.name}
          </MenuItem>
        ))}
      </Popover>

      <button
        type="button"
        className={cx(s.metaBtn, pinned && s.metaOn)}
        aria-pressed={pinned}
        onClick={() => onPinned(!pinned)}
        title={pinned ? "Unpin" : "Pin to top"}
      >
        <Pin size={13} fill={pinned ? "currentColor" : "none"} />
        <span>{pinned ? "Pinned" : "Pin"}</span>
      </button>

      {todoId ? (
        <span className={s.linked}>
          <Chip color={linkedSubject?.color ?? null} title="Linked task">
            <Link2 size={11} /> {linked ? linked.title || "Untitled task" : "Task unavailable"}
          </Chip>
          <button type="button" className={s.unlink} aria-label="Unlink task" title="Unlink task" onClick={() => onTodo(null)}><X size={12} /></button>
        </span>
      ) : (
        <Popover
          open={taskOpen}
          onClose={() => setTaskOpen(false)}
          className={s.taskPop}
          trigger={
            <button type="button" className={s.metaBtn} aria-haspopup="menu" aria-expanded={taskOpen} onClick={() => setTaskOpen((o) => !o)}>
              <Link2 size={13} /><span>Link task</span>
            </button>
          }
        >
          <TaskPicker todos={todos} subjects={subjects} onPick={(id) => { onTodo(id); setTaskOpen(false); }} />
        </Popover>
      )}

      <span className={s.metaSpacer} />
      <span className={s.edited} title={new Date(updatedAt).toLocaleString()}>Edited {relativeDate(updatedAt).toLowerCase()}</span>
      {/* Tucked behind "⋯" so it isn't a peer of Pin; deleting still shows an Undo toast. */}
      <Popover open={moreOpen} onClose={() => setMoreOpen(false)} align="right"
        trigger={
          <button type="button" className={s.metaBtn} aria-label="More" title="More" aria-haspopup="menu" aria-expanded={moreOpen}
            onClick={() => setMoreOpen((o) => !o)}>
            <MoreHorizontal size={14} />
          </button>
        }>
        <button type="button" role="menuitem" className={s.menuItem} onClick={() => { setMoreOpen(false); onDelete(); }}>
          <Trash2 size={13} /> <span>Delete note</span>
        </button>
      </Popover>
    </div>
  );
}

function MenuItem({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={active} className={cx(s.menuItem, active && s.menuActive)} onClick={onClick}>
      <span className={s.menuLabel}>{children}</span>
      {active && <Check size={13} />}
    </button>
  );
}

function TaskPicker({ todos, subjects, onPick }: { todos: Todo[]; subjects: Subject[]; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const colors = useMemo(() => new Map(subjects.map((x) => [x.id, x.color])), [subjects]);
  const open = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return todos.filter((t) => !t.done && (!ql || t.title.toLowerCase().includes(ql))).slice(0, 50);
  }, [todos, q]);
  useEffect(() => setIndex(0), [q]);

  return (
    <div className={s.taskPicker}>
      <div className={s.taskSearch}>
        <Search size={13} />
        <input
          ref={ref}
          value={q}
          placeholder="Find an open task"
          aria-label="Find an open task"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(open.length - 1, i + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
            else if (e.key === "Enter" && open[index]) { e.preventDefault(); onPick(open[index].id); }
          }}
        />
      </div>
      <div className={s.taskList}>
        {open.length === 0 && <div className={s.taskEmpty}>{q ? "No matching open tasks" : "No open tasks"}</div>}
        {open.map((t, i) => (
          <button
            key={t.id}
            type="button"
            className={cx(s.menuItem, i === index && s.menuActive)}
            onMouseEnter={() => setIndex(i)}
            onClick={() => onPick(t.id)}
            ref={i === index ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
          >
            <span className={s.menuLabel}>
              {t.subject_id ? <ColorDot color={colors.get(t.subject_id)} /> : <span className={s.dotEmpty} />}
              <span className={s.taskTitle}>{t.title || "Untitled task"}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
