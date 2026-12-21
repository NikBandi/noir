/**
 * Minimal alarms view: one centered column of Swipe Rows (same look as Todos > Minimal).
 * A full swipe turns the alarm on/off; the drawer offers Edit and Delete (immediate, undo toast).
 * Clicking a row opens the editor; the list ends with an "Add alarm" row.
 */
import { AnimatePresence, motion } from "motion/react";
import { spring, useReduceMotion } from "../../lib/motion";
import { Bell, BellOff, Link2, Plus, SquarePen, Trash2 } from "lucide-react";
import { contextActions, type MenuItem } from "../../app/contextMenu";
import { cx } from "../../components/ui";
import { BellToggle, SwipeRow } from "../../components/reactbits";
import { displayTime, isPassedOneOff, repeatSummary, type Alarm, type SoundOption } from "./api";
import s from "./AlarmsMinimal.module.css";

export interface AlarmsMinimalProps {
  alarms: Alarm[];
  sounds: SoundOption[];
  todos: Record<string, string>;
  onOpen: (a: Alarm | null) => void;
  onToggle: (a: Alarm, enabled: boolean) => void;
  onDelete: (a: Alarm) => void;
  menu: (a: Alarm) => MenuItem[];
}

export function AlarmsMinimal({ alarms, todos, onOpen, onToggle, onDelete, menu }: AlarmsMinimalProps) {
  const reduce = useReduceMotion();
  const rowMotion = reduce
    ? { initial: false as const, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { layout: "position" as const, initial: { opacity: 0, y: -6 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, height: 0 } };

  return (
    <div className={s.wrap}>
      <ul className={s.list} aria-label="Alarms">
        <AnimatePresence initial={false}>
          {alarms.map((a) => {
            const t = displayTime(a.time);
            const todo = a.todoId ? todos[a.todoId] : undefined;
            const name = `${t.clock} ${t.meridiem}${a.label ? `, ${a.label}` : ""}`;
            return (
              <motion.li key={a.id} className={s.item} {...rowMotion} transition={spring.snappy}>
                {/* Remount on toggle: a committed Swipe Row stays slid out, so a fresh one snaps back in. */}
                <SwipeRow
                  key={a.enabled ? "on" : "off"}
                  label={`Alarm ${name}`}
                  height={72}
                  radius={0}
                  className={s.swipe}
                  commitLabel={a.enabled ? "Release to turn off" : "Release to turn on"}
                  onCommit={() => onToggle(a, !a.enabled)}
                  actions={[
                    {
                      id: "toggle",
                      label: a.enabled ? "Turn off" : "Turn on",
                      icon: a.enabled ? <BellOff size={16} /> : <Bell size={16} />,
                      onSelect: () => onToggle(a, !a.enabled),
                    },
                    { id: "edit", label: "Edit", icon: <SquarePen size={16} />, onSelect: () => onOpen(a) },
                    { id: "delete", label: "Delete", icon: <Trash2 size={16} />, onSelect: () => onDelete(a) },
                  ]}
                >
                  <div
                    className={cx(s.row, !a.enabled && s.rowOff)}
                    role="button"
                    tabIndex={0}
                    aria-label={`Edit alarm ${name}`}
                    onClick={() => onOpen(a)}
                    {...contextActions(() => menu(a))}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(a); }
                    }}
                  >
                    <span className={s.time}>{t.clock}<span className={s.meridiem}>{t.meridiem}</span></span>
                    <span className={s.meta}>
                      <span className={cx(s.label, !a.label && s.labelEmpty)}>{a.label || "Alarm"}</span>
                      <span className={s.sub}>
                        {isPassedOneOff(a) ? `Passed · ${repeatSummary(a).replace("Once · ", "")}` : a.enabled ? repeatSummary(a) : `Off · ${repeatSummary(a)}`}
                        {a.todoId && <span className={s.todo}><Link2 size={11} /> {todo ?? "Linked todo"}</span>}
                      </span>
                    </span>
                    <span className={s.bell} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      <BellToggle checked={a.enabled} onChange={(v) => onToggle(a, v)}
                        label={a.enabled ? `Turn off ${name}` : `Turn on ${name}`} size={22} />
                    </span>
                  </div>
                </SwipeRow>
              </motion.li>
            );
          })}
        </AnimatePresence>

        <li className={cx(s.item, s.addItem)}>
          <button type="button" className={s.addRow} onClick={() => onOpen(null)}>
            <Plus size={16} />
            <span>Add alarm</span>
          </button>
        </li>
      </ul>
    </div>
  );
}
