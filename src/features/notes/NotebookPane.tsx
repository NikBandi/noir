/** Pane 1: notebooks (All, Pinned, one per subject, Unfiled). */
import type { ReactNode } from "react";
import { FileText, Inbox, PanelLeftClose, Pin } from "lucide-react";
import { ColorDot, IconButton, cx } from "../../components/ui";
import type { Subject } from "../todos/subjects";
import type { NoteCounts, NoteFilter } from "./repo";
import s from "./notes.module.css";

const same = (a: NoteFilter, b: NoteFilter) =>
  a.kind === b.kind && (a.kind !== "subject" || (b.kind === "subject" && a.id === b.id));

export function NotebookPane({ collapsed, subjects, counts, filter, onFilter, onToggle }: {
  collapsed: boolean;
  subjects: Subject[];
  counts: NoteCounts;
  filter: NoteFilter;
  onFilter: (f: NoteFilter) => void;
  onToggle: () => void;
}) {
  const item = (f: NoteFilter, icon: ReactNode, label: string, count: number) => (
    <button
      key={f.kind === "subject" ? f.id : f.kind}
      type="button"
      className={cx(s.nbItem, same(f, filter) && s.nbActive)}
      aria-current={same(f, filter) ? "true" : undefined}
      onClick={() => onFilter(f)}
    >
      <span className={s.nbIcon}>{icon}</span>
      <span className={s.nbLabel}>{label}</span>
      <span className={s.nbCount}>{count || ""}</span>
    </button>
  );

  return (
    <aside className={cx(s.notebooks, collapsed && s.notebooksCollapsed)} aria-hidden={collapsed || undefined} inert={collapsed || undefined}>
      <div className={s.nbInner}>
        <header className={s.nbHeader}>
          <span className={s.nbTitle}>Notes</span>
          <IconButton label="Collapse notebooks" size="sm" onClick={onToggle}><PanelLeftClose size={16} /></IconButton>
        </header>
        <nav className={s.nbList}>
          {item({ kind: "all" }, <FileText size={15} />, "All notes", counts.all)}
          {item({ kind: "pinned" }, <Pin size={15} />, "Pinned", counts.pinned)}
          {subjects.length > 0 && <div className={s.nbSection}>Subjects</div>}
          {subjects.map((sub) => item({ kind: "subject", id: sub.id }, <ColorDot color={sub.color} />, sub.name, counts.bySubject[sub.id] ?? 0))}
          <div className={s.nbDivider} />
          {item({ kind: "unfiled" }, <Inbox size={15} />, "Unfiled", counts.unfiled)}
        </nav>
      </div>
    </aside>
  );
}
