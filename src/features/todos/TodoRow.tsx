/**
 * One todo line. Reusable outside the Todos page (Today renders today's todos with it):
 * with no callbacks it toggles and renames through the repo directly, and hides actions it can't do.
 */
import { forwardRef, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ChevronRight, Crosshair, GripVertical, PanelRightOpen, Plus, Trash2 } from "lucide-react";
import { Checkbox, IconButton, cx } from "../../components/ui";
import { HoldButton } from "../../components/reactbits";
import { todayKey as getTodayKey } from "../../lib/dates";
import { useFocus } from "../focus/FocusContext";
import { setTodoDone, updateTodo, type Todo } from "./repo";
import { dueLabel, isOverdue } from "./due";
import s from "./TodoRow.module.css";

export interface TodoRowProps {
  todo: Todo;
  /** Completed focus sessions on this todo; shown as "◷ n" when above 0. */
  focusCount?: number;
  /** Subtodo progress for parents. */
  progress?: { done: number; total: number };
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /** Render indented as a subtodo. */
  isSub?: boolean;
  /** Override "today" (YYYY-MM-DD) for the due chip. */
  todayKey?: string;
  /** Default: `setTodoDone(todo.id, done)`. */
  onToggle?: (done: boolean) => void;
  /** Default: `updateTodo(todo.id, { title })`. */
  onRename?: (title: string) => void;
  /** Opens details; also fired by clicking the row's empty space. Hidden when absent. */
  onOpen?: () => void;
  /** Adds a subtodo ("+" action). Hidden when absent. */
  onAddSub?: () => void;
  /** Called after a completed hold on the delete action. Hidden when absent. */
  onDelete?: () => void;
  /** Show "Lock in on this". Default true. */
  showLockIn?: boolean;
  /** Pointer-down on the drag grip. Grip hidden when absent. */
  onDragHandle?: (e: PointerEvent) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  tabIndex?: number;
  /** Start in title-edit mode (e.g. a freshly added subtodo). */
  autoEdit?: boolean;
  className?: string;
}

export const TodoRow = forwardRef<HTMLDivElement, TodoRowProps>(function TodoRow(props, ref) {
  const {
    todo, focusCount = 0, progress, collapsed, onToggleCollapse, isSub, onOpen, onAddSub, onDelete,
    showLockIn = true, onDragHandle, onKeyDown, onFocus, tabIndex = 0, autoEdit, className,
  } = props;
  const today = props.todayKey ?? getTodayKey();
  const focus = useFocus();
  const reduce = useReducedMotion();
  const [editing, setEditing] = useState(!!autoEdit);
  const [draft, setDraft] = useState(todo.title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!editing) setDraft(todo.title); }, [todo.title, editing]);
  useEffect(() => { if (editing) { inputRef.current?.focus(); inputRef.current?.select(); } }, [editing]);

  const toggle = (v: boolean) => (props.onToggle ? props.onToggle(v) : void setTodoDone(todo.id, v));
  const commit = () => {
    setEditing(false);
    const t = draft.trim();
    if (!t) { setDraft(todo.title); return; }
    if (t !== todo.title) (props.onRename ? props.onRename(t) : void updateTodo(todo.id, { title: t }));
  };

  const onEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); commit(); (e.currentTarget.closest("[data-todo-id]") as HTMLElement | null)?.focus(); }
    else if (e.key === "Escape") { e.stopPropagation(); setDraft(todo.title); setEditing(false); (e.currentTarget.closest("[data-todo-id]") as HTMLElement | null)?.focus(); }
    else if (e.key === "Tab") commit(); // bubbles to the row, which indents/outdents
    else e.stopPropagation();
  };

  const onRowClick = (e: MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (onOpen && !el.closest("button, input, [data-title]")) onOpen();
  };

  const overdue = isOverdue(todo.due_date, todo.done, today);
  const isParent = !!progress && progress.total > 0;

  return (
    <div
      ref={ref}
      className={cx(s.row, isSub && s.sub, todo.done && s.done, className)}
      data-todo-id={todo.id}
      data-done={todo.done}
      tabIndex={tabIndex}
      onKeyDown={onKeyDown}
      onFocus={(e) => { if (e.target === e.currentTarget) onFocus?.(); }}
      onClick={onRowClick}
    >
      {onDragHandle && (
        <span className={s.grip} onPointerDown={(e) => { e.preventDefault(); onDragHandle(e); }} aria-hidden title="Drag to reorder">
          <GripVertical size={14} />
        </span>
      )}

      {!isSub && (
        isParent && onToggleCollapse ? (
          <button type="button" className={cx(s.chevron, !collapsed && s.open)} onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand subtodos" : "Collapse subtodos"} aria-expanded={!collapsed}>
            <ChevronRight size={14} />
          </button>
        ) : <span className={s.chevronSpace} />
      )}

      <Checkbox checked={todo.done} onChange={toggle} label={todo.done ? `Mark "${todo.title}" not done` : `Mark "${todo.title}" done`} className={s.check} />

      <div className={s.main}>
        {editing ? (
          <input ref={inputRef} className={s.edit} value={draft} aria-label="Todo title"
            onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={onEditKey} />
        ) : (
          <span className={s.title} data-title onClick={() => setEditing(true)}>
            <span className={s.titleText}>
              {todo.title || <span className={s.untitled}>Untitled</span>}
              <motion.span className={s.strike} aria-hidden initial={false}
                animate={{ scaleX: todo.done ? 1 : 0 }}
                transition={reduce ? { duration: 0 } : { duration: 0.32, ease: [0.22, 1, 0.36, 1] }} />
            </span>
          </span>
        )}
        {focusCount > 0 && <span className={s.meta} title={`${focusCount} focus session${focusCount === 1 ? "" : "s"}`}>◷ {focusCount}</span>}
        {isParent && <span className={cx(s.meta, s.progress)} aria-label={`${progress!.done} of ${progress!.total} subtodos done`}>{progress!.done}/{progress!.total}</span>}
      </div>

      <div className={s.actions}>
        {onAddSub && !isSub && <IconButton label="Add subtodo" className={s.act} onClick={onAddSub}><Plus size={15} /></IconButton>}
        {showLockIn && !todo.done && <IconButton label="Lock in on this" className={s.act} onClick={() => focus.lockIn(todo.id)}><Crosshair size={15} /></IconButton>}
        {onOpen && <IconButton label="Open details" className={s.act} onClick={onOpen}><PanelRightOpen size={15} /></IconButton>}
        {onDelete && (
          <HoldButton onComplete={onDelete} variant="ghost" size="sm" label="Hold to delete" className={s.act}>
            <Trash2 size={15} />
          </HoldButton>
        )}
      </div>

      {todo.due_date && (
        <span className={cx(s.chip, overdue && s.overdue, todo.done && s.chipDone)} title={overdue ? "Overdue" : todo.due_date}>
          {dueLabel(todo.due_date, today)}
        </span>
      )}
    </div>
  );
});
