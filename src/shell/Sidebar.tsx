import { AlarmClock, CalendarDays, CheckSquare, NotebookPen, Settings, Sun, Timer } from "lucide-react";
import type { ComponentType } from "react";
import { useNav, type Route } from "../app/nav";
import { useFocus } from "../features/focus/FocusContext";
import s from "./Sidebar.module.css";

const items: { route: Route; label: string; Icon: ComponentType }[] = [
  { route: "today", label: "Today", Icon: Sun },
  { route: "todos", label: "Todos", Icon: CheckSquare },
  { route: "calendar", label: "Calendar", Icon: CalendarDays },
  { route: "notes", label: "Notes", Icon: NotebookPen },
  { route: "focus", label: "Focus", Icon: Timer },
  { route: "alarms", label: "Alarms", Icon: AlarmClock },
];

const fmt = (ms: number) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

function NavItem({ route, label, Icon }: { route: Route; label: string; Icon: ComponentType }) {
  const nav = useNav();
  const active = nav.route === route;
  return (
    <button className={`${s.item} ${active ? s.active : ""}`} aria-current={active ? "page" : undefined} onClick={() => nav.go(route)}>
      <Icon /> {label}
    </button>
  );
}

export function Sidebar() {
  const focus = useFocus();
  const nav = useNav();
  const inSession = focus.status !== "idle";
  return (
    <aside className={s.sidebar}>
      <div className={s.brand}>NOIR</div>
      <nav className={s.nav}>{items.map((i) => <NavItem key={i.route} {...i} />)}</nav>
      <div className={s.spacer} />
      <div className={s.divider} />
      <NavItem route="settings" label="Settings" Icon={Settings} />
      <button className={s.lockIn} onClick={() => (inSession ? nav.go("focus") : focus.lockIn())}>
        {inSession ? <><Timer size={16} /><span className={s.timer}>{fmt(focus.remainingMs)}</span></> : "Lock in"}
      </button>
    </aside>
  );
}
