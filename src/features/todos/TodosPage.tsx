/**
 * Todos shell, full width. Header: title, subject switcher (All + subjects + Manage), view switch.
 * Second row: Active | Done tabs, tag filter chips, Tags on/off. Body: the active view; right: DetailPanel.
 * Keys: 1–4 switch views (except while a task card is focused: there 1–3 set its stage), / jumps to the
 * tag filter, Esc closes the panel.
 */
import { useShortcut } from "../../app/shortcuts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Ellipsis, Tags } from "lucide-react";
import { ColorDot, cx } from "../../components/ui";
import { RubberSegment } from "../../components/reactbits";
import { getSetting, setSetting } from "../../lib/settings";
import { useTaskData } from "./useTaskData";
import type { Todo } from "./repo";
import type { TodoView, ViewProps } from "./views/types";
import { LanesView } from "./views/LanesView";
import { BoardView } from "./views/BoardView";
import { WeekView } from "./views/WeekView";
import { MinimalView } from "./views/MinimalView";
import { DetailPanel } from "./DetailPanel";
import { DoneView } from "./DoneView";
import { isDragging } from "./dnd";
import { SubjectManager } from "./SubjectManager";
import { TagFilterBar } from "./TagFilterBar";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { ReactNode } from "react";
import { dur, ease, useReduceMotion } from "../../lib/motion";
import s from "./TodosPage.module.css";

const VIEWS: { value: TodoView; label: string }[] = [
  { value: "lanes", label: "Lanes" }, { value: "board", label: "Board" }, { value: "week", label: "Week" }, { value: "minimal", label: "Minimal" },
];
const VIEW_COMPONENTS = { lanes: LanesView, board: BoardView, week: WeekView, minimal: MinimalView };
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Focus is on a task card / row (or inside one, e.g. its stage buttons). */
const onTaskCard = (el: EventTarget | null) => el instanceof Element && !!el.closest("[data-task-focus]");

/** One view layer. While it exits it is inert (no focus, no Mod+N target) and lets clicks through. */
function ViewLayer({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return <div inert={!present} style={{ height: "100%", pointerEvents: present ? undefined : "none" }}>{children}</div>;
}

export function TodosPage() {
  const data = useTaskData();
  const reduce = useReduceMotion();
  const [view, setViewState] = useState<TodoView>("lanes");
  const [showTags, setShowTagsState] = useState(true);
  const [subject, setSubjectState] = useState<string | null>(null);
  const [tab, setTab] = useState<"active" | "done">("active");
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const tagBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void (async () => {
      const [v, t, sub] = await Promise.all([
        getSetting<TodoView>("todos.view", "lanes"), getSetting("todos.showTags", true), getSetting<string | null>("todos.subject", null),
      ]);
      if (VIEWS.some((x) => x.value === v)) setViewState(v);
      setShowTagsState(t !== false);
      setSubjectState(sub);
    })();
  }, []);
  const setView = (v: TodoView) => { setViewState(v); setTab("active"); void setSetting("todos.view", v); };
  const setShowTags = (v: boolean) => { setShowTagsState(v); void setSetting("todos.showTags", v); };
  const setSubject = (v: string | null) => { setSubjectState(v); void setSetting("todos.subject", v); };

  // A deleted subject falls back to All.
  const subjectFilter = subject && (data.loading || data.subjectById[subject]) ? subject : null;
  // Drop filters on tags that no longer exist.
  const liveTagFilter = useMemo(() => tagFilter.filter((id) => data.tagById[id]), [tagFilter, data.tagById]);
  const activeTagFilter = showTags ? liveTagFilter : [];

  // The open task was deleted (or undo reloaded without it): drop the stale id so it can't reopen later.
  useEffect(() => {
    if (!openId || data.loading) return;
    const exists = data.tasks.some((t) => t.id === openId) || Object.values(data.subtasks).some((l) => l.some((t) => t.id === openId));
    if (!exists) setOpenId(null);
  }, [openId, data.tasks, data.subtasks, data.loading]);

  const { tasks, recentDone, tagCounts, subjectCounts, activeTotal } = useMemo(() => {
    const cutoff = Date.now() - WEEK_MS;
    const inSubject = (t: Todo) => !subjectFilter || t.subject_id === subjectFilter;
    const inTags = (t: Todo) => !activeTagFilter.length || t.tag_ids.some((id) => activeTagFilter.includes(id));
    const active = data.tasks.filter((t) => t.stage !== "done");
    const tagCounts: Record<string, number> = {};
    const subjectCounts: Record<string, number> = {};
    // Tag counts follow the current tab (open tasks on Active, completed ones on Done).
    const counted = tab === "done" ? data.tasks.filter((t) => t.done) : active;
    for (const t of counted) if (inSubject(t)) for (const id of t.tag_ids) tagCounts[id] = (tagCounts[id] ?? 0) + 1;
    for (const t of active) {
      if (t.subject_id) subjectCounts[t.subject_id] = (subjectCounts[t.subject_id] ?? 0) + 1;
    }
    return {
      tasks: active.filter((t) => inSubject(t) && inTags(t)),
      recentDone: data.tasks.filter((t) => t.stage === "done" && (t.done_at ?? t.updated_at) >= cutoff && inSubject(t) && inTags(t)),
      tagCounts, subjectCounts, activeTotal: active.length,
    };
  }, [data.tasks, subjectFilter, activeTagFilter, tab]);

  // Keyboard: 1–4 views, / tag filter, Esc closes the panel.
  const openRef = useRef(openId);
  openRef.current = openId;
  // On a focused card, 1–3 set its stage (StageActions); don't switch views from a card at all.
  const viewKey = (i: number) => (e: KeyboardEvent) => { if (onTaskCard(e.target)) return false; setView(VIEWS[i].value); };
  const sc = { group: "Todos", scope: "todos" } as const;
  useShortcut({ ...sc, id: "todos.view.1", keys: "1", label: `${VIEWS[0].label} view`, run: viewKey(0) });
  useShortcut({ ...sc, id: "todos.view.2", keys: "2", label: `${VIEWS[1].label} view`, run: viewKey(1) });
  useShortcut({ ...sc, id: "todos.view.3", keys: "3", label: `${VIEWS[2].label} view`, run: viewKey(2) });
  useShortcut({ ...sc, id: "todos.view.4", keys: "4", label: `${VIEWS[3].label} view`, run: viewKey(3) });
  useShortcut({
    ...sc, id: "todos.tags", keys: "/", label: "Jump to the tag filter",
    run: () => { const first = tagBarRef.current?.querySelector<HTMLButtonElement>("button"); if (!first) return false; first.focus(); },
  });
  useShortcut({
    ...sc, id: "todos.close", keys: "Escape", label: "Close the task panel",
    when: () => !!openRef.current && !isDragging(), run: () => setOpenId(null),
  });
  useShortcut({
    ...sc, id: "todos.new", keys: "Mod+N", label: "New todo", allowInInputs: true,
    run: () => {
      if (tab !== "active") setTab("active");
      // The add row of the current view: a button that opens an input, or the input itself.
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>("main [data-add-task]:not([inert] *)");
        if (el instanceof HTMLInputElement) el.focus(); else el?.click();
      });
    },
  });

  const props: ViewProps = { data, tasks, showTags, onOpen: setOpenId, subjectFilter, recentDone, tagFilter: activeTagFilter };
  const View = VIEW_COMPONENTS[view];

  return (
    <div className={s.page}>
      <header className={s.header}>
        <h1 className={s.title}>Todos</h1>
        {/* Subjects load after first paint: hold the row invisible until then and fade it in, so
            "Manage" never jumps sideways when the pills arrive. */}
        <motion.nav className={s.subjects} aria-label="Subject" initial={false}
          animate={{ opacity: data.loading ? 0 : 1 }} transition={{ duration: reduce ? 0 : dur.base, ease: ease.out }}>
          <button type="button" className={cx(s.pill, !subjectFilter && s.pillOn)} aria-pressed={!subjectFilter} onClick={() => setSubject(null)}>
            All<span className={s.pillCount}>{activeTotal}</span>
          </button>
          {data.subjects.map((x) => (
            <button key={x.id} type="button" className={cx(s.pill, subjectFilter === x.id && s.pillOn)} aria-pressed={subjectFilter === x.id}
              onClick={() => setSubject(subjectFilter === x.id ? null : x.id)}>
              <ColorDot color={x.color} />{x.name}{(subjectCounts[x.id] ?? 0) > 0 && <span className={s.pillCount} title={`${subjectCounts[x.id]} open`}>{subjectCounts[x.id]}</span>}
            </button>
          ))}
          <button type="button" className={cx(s.pill, s.manage)} onClick={() => setManaging(true)} aria-label="Manage subjects" title="Manage subjects">
            <Ellipsis size={15} />Manage
          </button>
        </motion.nav>
        <RubberSegment value={view} onChange={setView} label="View" options={VIEWS} className={s.viewSwitch} />
      </header>

      <div className={s.toolbar}>
        <RubberSegment size="sm" value={tab} onChange={setTab} label="Tab"
          options={[{ value: "active", label: "Active" }, { value: "done", label: "Done" }]} />
        <div className={s.tagSlot}>
          {showTags && <TagFilterBar ref={tagBarRef} tags={data.tags} counts={tagCounts} selected={liveTagFilter} onChange={setTagFilter} />}
        </div>
        <button type="button" className={cx(s.tagsToggle, showTags && s.tagsToggleOn)} aria-pressed={showTags}
          onClick={() => setShowTags(!showTags)} title={showTags ? "Hide tags" : "Show tags"}>
          <Tags size={14} />Tags <span className={s.toggleState}>{showTags ? "on" : "off"}</span>
        </button>
      </div>

      <div className={s.main}>
        <div className={s.viewArea}>
          {/* View switch: crossfade. popLayout lifts the exiting view out of flow (absolute, same spot), so
              the new view takes its place at once and the two overlap instead of stacking vertically. */}
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={tab === "active" ? view : "done"} style={{ height: "100%" }}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.12, ease: ease.out } }}
              transition={{ duration: reduce ? 0 : dur.base, ease: ease.out }}>
              <ViewLayer>
                {tab === "active"
                  ? <View {...props} />
                  : <DoneView data={data} subjectFilter={subjectFilter} tagFilter={activeTagFilter} onOpen={setOpenId} />}
              </ViewLayer>
            </motion.div>
          </AnimatePresence>
        </div>
        <DetailPanel taskId={openId} data={data} onClose={() => setOpenId(null)} />
      </div>

      <SubjectManager open={managing} onClose={() => setManaging(false)} subjects={data.subjects} />
    </div>
  );
}
