/** The Done tab: every completed task, newest first, grouped by day. Uncheck to send it back to To do. */
import { useMemo, useState } from "react";
import { format } from "date-fns";
import { Search } from "lucide-react";
import { Checkbox, EmptyState } from "../../components/ui";
import { setTodoDone, type Todo } from "./repo";
import type { TaskData } from "./useTaskData";
import { dayHeading, TaskMeta } from "./detailBits";
import s from "./DoneView.module.css";

export interface DoneViewProps { data: TaskData; subjectFilter: string | null; tagFilter?: string[]; onOpen: (id: string) => void }

export function DoneView({ data, subjectFilter, tagFilter, onOpen }: DoneViewProps) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const groups = useMemo(() => {
    const done = data.tasks
      .filter((t) => t.done && (!subjectFilter || t.subject_id === subjectFilter)
        && (!tagFilter?.length || t.tag_ids.some((id) => tagFilter.includes(id))) && (!q || t.title.toLowerCase().includes(q)))
      .sort((a, b) => (b.done_at ?? b.updated_at) - (a.done_at ?? a.updated_at));
    const out: { label: string; items: Todo[] }[] = [];
    const nowMs = Date.now();
    for (const t of done) {
      const label = dayHeading(t.done_at ?? t.updated_at, nowMs);
      const last = out[out.length - 1];
      if (last?.label === label) last.items.push(t);
      else out.push({ label, items: [t] });
    }
    return out;
  }, [data.tasks, subjectFilter, tagFilter, q]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <div className={s.wrap}>
      <label className={s.search}>
        <Search size={15} className={s.searchIcon} aria-hidden />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search completed tasks" aria-label="Search completed tasks"
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setQuery(""); e.currentTarget.blur(); } }} />
        {total > 0 && <span className={s.total}>{total}</span>}
      </label>

      {!data.loading && !groups.length && (
        <EmptyState title={q ? "No matches" : "Nothing finished yet"}>
          {q ? "Try a different search." : "Finished tasks gather here, one small win at a time."}
        </EmptyState>
      )}

      {groups.map((g) => (
        <section key={g.label} className={s.group}>
          <h3 className={s.heading}>{g.label} <span className={s.headCount}>{g.items.length}</span></h3>
          <ul className={s.list}>
            {g.items.map((t) => (
              <li key={t.id} className={s.row} role="button" tabIndex={0}
                onClick={() => onOpen(t.id)}
                onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpen(t.id); }}>
                <Checkbox checked onChange={() => void setTodoDone(t.id, false)} label={`Restore ${t.title} to To do`} />
                <span className={s.title}>{t.title}</span>
                <TaskMeta task={t} data={data} />
                <span className={s.time}>{format(t.done_at ?? t.updated_at, "h:mm a")}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
