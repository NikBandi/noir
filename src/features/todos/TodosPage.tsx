import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { AnimatePresence, MotionConfig, Reorder, motion, useDragControls, useReducedMotion } from "motion/react";
import { Plus, X } from "lucide-react";
import { EmptyState, Page, cx } from "../../components/ui";
import { RubberSegment } from "../../components/reactbits";
import { todayKey as getTodayKey } from "../../lib/dates";
import { alarmsForTodo, deleteAlarm } from "../alarms/api";
import { createTodo, deleteTodo, restoreTodos, setSortOrders, setTodoDone, updateTodo, type Todo } from "./repo";
import { useTodos } from "./useTodos";
import { shiftKey } from "./due";
import { TodoRow } from "./TodoRow";
import { TodoDetail } from "./TodoDetail";
import s from "./TodosPage.module.css";

type Filter = "all" | "today" | "upcoming" | "done";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" }, { value: "today", label: "Today" }, { value: "upcoming", label: "Upcoming" }, { value: "done", label: "Done" },
];
const EMPTY: Record<Filter, { title: string; body: string }> = {
  all: { title: "No todos yet", body: "Type above and press Enter. Press N any time to jump back here." },
  today: { title: "Nothing due today", body: "Todos due today, and anything overdue, show up here." },
  upcoming: { title: "Nothing upcoming", body: "Give a todo a future due date and it will wait here." },
  done: { title: "Nothing crossed out yet", body: "Check a todo off and it lands here." },
};

/** How long a just-toggled row holds its place before settling (strike-through draws first). */
const SETTLE_MS = 650;
const COLLAPSE_KEY = "noir.todos.collapsed";

interface Toast { id: string; message: ReactNode; actionLabel?: string; onAction?: () => void; duration: number; onExpire?: () => void }
interface Group { top: Todo; kids: Todo[]; allKids: Todo[] }

const isTyping = (el: Element | null) =>
  !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable);

export function TodosPage() {
  const { todos, focusCounts, loading, error, setTodos } = useTodos();
  const reduce = useReducedMotion();
  const today = getTodayKey();
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [addingSub, setAddingSub] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? "[]") as string[]); } catch { return new Set(); }
  });
  /** id -> the `done` value it had before a toggle, held for SETTLE_MS so the row doesn't jump mid-animation. */
  const [settle, setSettle] = useState<Record<string, boolean>>({});
  const settleTimers = useRef(new Map<string, number>());
  const addRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const todosRef = useRef(todos);
  todosRef.current = todos;

  useEffect(() => { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])); }, [collapsed]);

  // ---- toasts --------------------------------------------------------------------------------------
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastTimers = useRef(new Map<string, { timer: number; toast: Toast }>());
  const dismiss = useCallback((id: string, expired: boolean) => {
    const entry = toastTimers.current.get(id);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    toastTimers.current.delete(id);
    setToasts((ts) => ts.filter((t) => t.id !== id));
    if (expired) entry.toast.onExpire?.();
  }, []);
  const pushToast = useCallback((t: Omit<Toast, "id">) => {
    const toast = { ...t, id: crypto.randomUUID() };
    const timer = window.setTimeout(() => dismiss(toast.id, true), toast.duration);
    toastTimers.current.set(toast.id, { timer, toast });
    setToasts((ts) => [...ts.slice(-2), toast]);
  }, [dismiss]);
  useEffect(() => () => {
    // Leaving the page finalizes pending toasts (e.g. removes reminders of deleted todos).
    for (const [, e] of toastTimers.current) { window.clearTimeout(e.timer); e.toast.onExpire?.(); }
    toastTimers.current.clear();
    for (const t of settleTimers.current.values()) window.clearTimeout(t);
  }, []);

  // ---- derived list --------------------------------------------------------------------------------
  const { groups, flat, byId, kidsOf } = useMemo(() => {
    const byId = new Map(todos.map((t) => [t.id, t]));
    const eff = (t: Todo) => settle[t.id] ?? t.done;
    const cmp = (a: Todo, b: Todo) => Number(eff(a)) - Number(eff(b)) || a.sort_order - b.sort_order || a.created_at - b.created_at;
    const kidsOf = new Map<string, Todo[]>();
    const tops: Todo[] = [];
    for (const t of todos) {
      if (t.parent_id && byId.has(t.parent_id)) {
        const k = kidsOf.get(t.parent_id) ?? [];
        k.push(t);
        kidsOf.set(t.parent_id, k);
      } else tops.push(t);
    }
    for (const k of kidsOf.values()) k.sort(cmp);
    tops.sort(cmp);

    const matches = (t: Todo) => {
      const d = eff(t);
      switch (filter) {
        case "all": return true;
        case "today": return t.due_date === today || (!!t.due_date && t.due_date < today && !d);
        case "upcoming": return !!t.due_date && t.due_date > today && !d;
        case "done": return d;
      }
    };
    const groups: Group[] = [];
    for (const top of tops) {
      const allKids = kidsOf.get(top.id) ?? [];
      if (matches(top)) groups.push({ top, kids: allKids, allKids });
      else {
        const kids = allKids.filter(matches);
        if (kids.length) groups.push({ top, kids, allKids });
      }
    }
    const flat: Todo[] = [];
    for (const g of groups) { flat.push(g.top); if (!collapsed.has(g.top.id)) flat.push(...g.kids); }
    return { groups, flat, byId, kidsOf };
  }, [todos, settle, filter, today, collapsed]);

  // Restore keyboard focus to a row after it moved (indent/outdent remounts it).
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-todo-id="${id}"]`);
    if (el) { el.focus(); pendingFocus.current = null; }
  });

  const focusRow = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-todo-id="${id}"]`)?.focus();

  // ---- actions -------------------------------------------------------------------------------------
  const patchLocal = (id: string, patch: Partial<Todo>) => setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const add = async () => {
    const title = draft.trim();
    if (!title) return;
    setDraft("");
    const due = filter === "today" ? today : filter === "upcoming" ? shiftKey(today, 1) : null;
    if (filter === "done") setFilter("all");
    await createTodo({ title, dueDate: due });
  };

  const toggle = async (t: Todo, done: boolean) => {
    const prevTimer = settleTimers.current.get(t.id);
    if (prevTimer) window.clearTimeout(prevTimer);
    setSettle((m) => (t.id in m ? m : { ...m, [t.id]: t.done }));
    settleTimers.current.set(t.id, window.setTimeout(() => {
      settleTimers.current.delete(t.id);
      setSettle((m) => { const n = { ...m }; delete n[t.id]; return n; });
    }, reduce ? 0 : SETTLE_MS));
    patchLocal(t.id, { done, done_at: done ? Date.now() : null });
    await setTodoDone(t.id, done);

    if (done && t.parent_id) {
      const parent = todosRef.current.find((x) => x.id === t.parent_id);
      const siblings = todosRef.current.filter((x) => x.parent_id === t.parent_id);
      if (parent && !parent.done && siblings.every((x) => x.id === t.id || x.done)) {
        pushToast({
          message: <>All subtodos done. Complete <b>{parent.title}</b> too?</>,
          actionLabel: "Complete", duration: 8000,
          onAction: () => { const p = todosRef.current.find((x) => x.id === parent.id); if (p) void toggle(p, true); },
        });
      }
    }
  };

  const remove = async (t: Todo) => {
    if (detailId && (detailId === t.id || byId.get(detailId)?.parent_id === t.id)) setDetailId(null);
    const ids = await deleteTodo(t.id);
    pushToast({
      message: <>Deleted <b>{t.title || "Untitled"}</b>{ids.length > 1 ? ` and ${ids.length - 1} subtodo${ids.length > 2 ? "s" : ""}` : ""}</>,
      actionLabel: "Undo", duration: 5000,
      onAction: () => void restoreTodos(ids),
      // Once the undo window closes, drop the reminders that belonged to the deleted todos.
      onExpire: () => { for (const id of ids) alarmsForTodo(id).then((as) => Promise.all(as.map((a) => deleteAlarm(a.id)))).catch(() => {}); },
    });
  };

  /** Tab: make `t` the last subtodo of the top-level row above it. */
  const indent = (t: Todo): boolean => {
    const isTop = !t.parent_id || !byId.has(t.parent_id);
    if (!isTop || (kidsOf.get(t.id)?.length ?? 0) > 0) return false;
    const i = groups.findIndex((g) => g.top.id === t.id);
    if (i <= 0) return false;
    const parent = groups[i - 1].top;
    const kids = kidsOf.get(parent.id) ?? [];
    const sort_order = kids.reduce((m, k) => Math.max(m, k.sort_order), 0) + 1;
    pendingFocus.current = t.id;
    setCollapsed((c) => { if (!c.has(parent.id)) return c; const n = new Set(c); n.delete(parent.id); return n; });
    patchLocal(t.id, { parent_id: parent.id, sort_order });
    void updateTodo(t.id, { parent_id: parent.id, sort_order });
    return true;
  };

  /** Shift+Tab: lift a subtodo out to sit right below its parent. */
  const outdent = (t: Todo): boolean => {
    const parent = t.parent_id ? byId.get(t.parent_id) : undefined;
    if (!parent) return false;
    const next = todos
      .filter((x) => (!x.parent_id || !byId.has(x.parent_id)) && x.sort_order > parent.sort_order)
      .reduce<number | null>((m, x) => (m === null || x.sort_order < m ? x.sort_order : m), null);
    const sort_order = next === null ? parent.sort_order + 1 : (parent.sort_order + next) / 2;
    pendingFocus.current = t.id;
    patchLocal(t.id, { parent_id: null, sort_order });
    void updateTodo(t.id, { parent_id: null, sort_order });
    return true;
  };

  const setCollapse = (id: string, v: boolean) =>
    setCollapsed((c) => { if (c.has(id) === v) return c; const n = new Set(c); if (v) n.add(id); else n.delete(id); return n; });

  const onRowKey = (t: Todo) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
      if (e.shiftKey ? outdent(t) : indent(t)) e.preventDefault();
      return;
    }
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey) return;
    const i = flat.findIndex((x) => x.id === t.id);
    const hasKids = (kidsOf.get(t.id)?.length ?? 0) > 0;
    switch (e.key) {
      case "ArrowDown": if (flat[i + 1]) focusRow(flat[i + 1].id); break;
      case "ArrowUp": if (i > 0) focusRow(flat[i - 1].id); else addRef.current?.focus(); break;
      case "ArrowRight": if (hasKids) setCollapse(t.id, false); break;
      case "ArrowLeft": if (hasKids && !collapsed.has(t.id)) setCollapse(t.id, true); else if (t.parent_id) focusRow(t.parent_id); break;
      case " ": void toggle(t, !t.done); break;
      case "Enter": setDetailId(t.id); break;
      case "Delete": case "Backspace": break; // deliberate no-op: deleting needs a hold
      default: return;
    }
    e.preventDefault();
  };

  // ---- drag reorder --------------------------------------------------------------------------------
  const dirty = useRef(new Set<string>());
  /** Give the reordered ids the same sort_order slots they had, in their new order (hidden rows keep theirs). */
  const reorder = (newIds: string[]) => {
    // Done rows always settle below open ones; ignore drag steps that would interleave them.
    const doneFlags = newIds.map((id) => settle[id] ?? byId.get(id)?.done ?? false);
    if (doneFlags.some((d, i) => i > 0 && doneFlags[i - 1] && !d)) return;
    const slots = newIds.map((id) => byId.get(id)?.sort_order ?? 0).sort((a, b) => a - b);
    const unique = new Set(slots).size === slots.length;
    const next = new Map(newIds.map((id, i) => [id, unique ? slots[i] : (slots[0] ?? 0) + i]));
    for (const [id, so] of next) if (byId.get(id)?.sort_order !== so) dirty.current.add(id);
    setTodos((prev) => prev.map((t) => (next.has(t.id) ? { ...t, sort_order: next.get(t.id)! } : t)));
  };
  const persistOrder = () => {
    const ids = [...dirty.current];
    dirty.current.clear();
    const orders = ids.map((id) => ({ id, sort_order: todosRef.current.find((t) => t.id === id)?.sort_order ?? 0 }));
    void setSortOrders(orders);
  };

  // ---- global shortcuts ----------------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const ctrlN = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n";
      const plainN = !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "n" && !isTyping(document.activeElement);
      if (ctrlN || plainN) { e.preventDefault(); addRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closeDetail = useCallback(() => {
    const id = detailId;
    setDetailId(null);
    if (id) requestAnimationFrame(() => focusRow(id));
  }, [detailId]);

  // ---- render --------------------------------------------------------------------------------------
  const openCount = todos.filter((t) => !t.done).length;
  const doneToday = todos.filter((t) => t.done && t.done_at && t.done_at >= new Date().setHours(0, 0, 0, 0)).length;
  const tabStop = flat.some((t) => t.id === activeId) ? activeId : flat[0]?.id;
  const detail = detailId ? byId.get(detailId) ?? null : null;

  const row = (t: Todo, opts: { isSub: boolean; allKids?: Todo[]; startDrag: (e: PointerEvent) => void }) => (
    <TodoRow
      todo={t}
      isSub={opts.isSub}
      todayKey={today}
      focusCount={focusCounts[t.id] ?? 0}
      progress={opts.allKids?.length ? { done: opts.allKids.filter((k) => k.done).length, total: opts.allKids.length } : undefined}
      collapsed={collapsed.has(t.id)}
      onToggleCollapse={() => setCollapse(t.id, !collapsed.has(t.id))}
      onToggle={(v) => void toggle(t, v)}
      onRename={(title) => { patchLocal(t.id, { title }); void updateTodo(t.id, { title }); }}
      onOpen={() => setDetailId(t.id)}
      onAddSub={opts.isSub ? undefined : () => { setCollapse(t.id, false); setAddingSub(t.id); }}
      onDelete={() => void remove(t)}
      onDragHandle={opts.startDrag}
      onKeyDown={onRowKey(t)}
      onFocus={() => setActiveId(t.id)}
      tabIndex={tabStop === t.id ? 0 : -1}
      className={cx(detailId === t.id && s.selected)}
    />
  );

  return (
    <MotionConfig reducedMotion="user">
      <Page
        title="Todos"
        subtitle={loading ? " " : `${openCount} open${doneToday ? ` · ${doneToday} done today` : ""}`}
      >
        <form className={s.add} onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Plus size={16} className={s.addIcon} aria-hidden />
          <input
            ref={addRef}
            className={s.addInput}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && flat[0]) { e.preventDefault(); focusRow(flat[0].id); }
              if (e.key === "Escape") { setDraft(""); e.currentTarget.blur(); }
            }}
            placeholder={filter === "today" ? "Add a todo for today…" : filter === "upcoming" ? "Add a todo for tomorrow…" : "Add a todo…"}
            aria-label="Add a todo"
            autoFocus
          />
          <kbd className={s.kbd} aria-hidden>N</kbd>
        </form>

        <div className={s.toolbar}>
          <RubberSegment options={FILTERS} value={filter} onChange={setFilter} size="sm" label="Filter todos" />
        </div>

        {error ? (
          <EmptyState title="Couldn't load todos">{error}</EmptyState>
        ) : loading ? null : groups.length === 0 ? (
          <EmptyState title={EMPTY[filter].title}>{EMPTY[filter].body}</EmptyState>
        ) : (
          <div ref={listRef} className={s.list} role="list" aria-label="Todos">
            <Reorder.Group as="div" axis="y" values={groups.map((g) => g.top.id)} onReorder={reorder} className={s.group}>
              {groups.map((g) => (
                <DragItem key={g.top.id} id={g.top.id} onDragEnd={persistOrder}>
                  {(startDrag) => (
                    <>
                      {row(g.top, { isSub: false, allKids: g.allKids, startDrag })}
                      <AnimatePresence initial={false}>
                        {!collapsed.has(g.top.id) && (g.kids.length > 0 || addingSub === g.top.id) && (
                          <motion.div
                            key="kids"
                            className={s.kids}
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          >
                            {g.kids.length > 0 && (
                              <Reorder.Group as="div" axis="y" values={g.kids.map((k) => k.id)} onReorder={reorder} className={s.group}>
                                {g.kids.map((k) => (
                                  <DragItem key={k.id} id={k.id} onDragEnd={persistOrder}>
                                    {(startKidDrag) => row(k, { isSub: true, startDrag: startKidDrag })}
                                  </DragItem>
                                ))}
                              </Reorder.Group>
                            )}
                            {addingSub === g.top.id && (
                              <SubAdd
                                onAdd={(title) => void createTodo({ title, parentId: g.top.id, dueDate: filter === "today" ? today : null })}
                                onClose={(refocus) => { setAddingSub(null); if (refocus) focusRow(g.top.id); }}
                              />
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </>
                  )}
                </DragItem>
              ))}
            </Reorder.Group>
          </div>
        )}
      </Page>

      <AnimatePresence>
        {detail && (
          <TodoDetail
            key={detail.id}
            todo={detail}
            parent={detail.parent_id ? byId.get(detail.parent_id) ?? null : null}
            focusCount={focusCounts[detail.id] ?? 0}
            onClose={closeDetail}
            onDelete={() => void remove(detail)}
          />
        )}
      </AnimatePresence>

      <div className={s.toasts} aria-live="polite">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div key={t.id} className={s.toast} layout
              initial={{ opacity: 0, y: 16, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ type: "spring", stiffness: 500, damping: 34 }}>
              <span className={s.toastMsg}>{t.message}</span>
              {t.actionLabel && (
                <button type="button" className={s.toastAction} onClick={() => { t.onAction?.(); dismiss(t.id, false); }}>{t.actionLabel}</button>
              )}
              <button type="button" className={s.toastClose} aria-label="Dismiss" onClick={() => dismiss(t.id, true)}><X size={14} /></button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

/** A Reorder item that only drags from its grip (via drag controls), so clicks and text editing stay normal. */
function DragItem({ id, onDragEnd, children }: { id: string; onDragEnd: () => void; children: (startDrag: (e: PointerEvent) => void) => ReactNode }) {
  const controls = useDragControls();
  return (
    <Reorder.Item as="div" value={id} dragListener={false} dragControls={controls} onDragEnd={onDragEnd}
      tabIndex={-1} className={s.item} whileDrag={{ scale: 1.01 }} role="listitem">
      {children((e) => controls.start(e))}
    </Reorder.Item>
  );
}

/** Inline input under a parent for adding subtodos. Enter adds and stays open; Esc or blurring empty closes. */
function SubAdd({ onAdd, onClose }: { onAdd: (title: string) => void; onClose: (refocus: boolean) => void }) {
  const [v, setV] = useState("");
  return (
    <div className={s.subAdd}>
      <Plus size={14} className={s.addIcon} aria-hidden />
      <input
        autoFocus
        className={s.subAddInput}
        value={v}
        placeholder="Add a subtodo…"
        aria-label="Add a subtodo"
        onChange={(e) => setV(e.target.value)}
        onBlur={() => { if (!v.trim()) onClose(false); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); const t = v.trim(); if (t) { onAdd(t); setV(""); } else onClose(true); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(true); }
        }}
      />
    </div>
  );
}
