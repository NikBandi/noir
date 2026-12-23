/** Detail panel "Repeat" row: Off / Daily / Weekly / Monthly / Yearly / chosen days, with a plain summary. */
import { useEffect, useState } from "react";
import { cx } from "../../components/ui";
import { toast } from "../../app/contextMenu";
import { todayKey } from "../../lib/dates";
import type { Todo } from "./repo";
import { getRepeat, setTaskRepeat } from "./repeats";
import { REPEAT_OPTIONS, WEEKDAYS, describeRule, type RepeatFreq, type RepeatRule } from "./repeatRule";
import { MenuSelect } from "./MenuSelect";
import s from "./DetailPanel.module.css";

export function DetailRepeat({ task }: { task: Todo }) {
  const [rule, setRule] = useState<RepeatRule | null>(null);
  // The template id whose rule is in `rule`; until it matches, the row stays empty instead of showing a wrong "Off".
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!task.repeat_id) { setRule(null); return; }
    const id = task.repeat_id;
    getRepeat(id).then((r) => { if (live) { setRule(r); setLoadedFor(id); } }).catch(console.error);
    return () => { live = false; };
  }, [task.repeat_id, task.updated_at]);

  const save = (next: RepeatRule | null) => {
    const prev = rule;
    setRule(next);
    setTaskRepeat(task, next).catch((e) => { console.error(e); setRule(prev); toast("Couldn't save the repeat"); });
  };
  // A new repeat starts on the task's due date, or today if that is earlier (or unset).
  const today = todayKey();
  const anchor = rule?.anchor ?? (task.due_date && task.due_date > today ? task.due_date : today);
  const pick = (v: RepeatFreq | "off") => {
    if (v === "off") return save(null);
    const wd = new Date(`${anchor}T00:00`).getDay();
    save({ freq: v, anchor, days: v === "days" ? (rule?.days.length ? rule.days : [wd]) : [] });
  };
  const toggleDay = (d: number) => {
    if (!rule) return;
    const days = rule.days.includes(d) ? rule.days.filter((x) => x !== d) : [...rule.days, d];
    if (days.length) save({ ...rule, days });
  };
  const current = rule?.freq ?? "off";
  const loading = !!task.repeat_id && loadedFor !== task.repeat_id && !rule;
  if (loading) return <div className={s.repeat} aria-busy />;

  return (
    <div className={s.repeat} style={task.repeat_id ? { animation: "m-fade var(--dur-quick) ease-out" } : undefined}>
      <MenuSelect label="Repeat" value={current} options={REPEAT_OPTIONS} onPick={pick} />
      {rule?.freq === "days" && (
        <div className={s.repeatDays} role="group" aria-label="Repeat on">
          {WEEKDAYS.map((w) => (
            <button key={w.value} type="button" aria-pressed={rule.days.includes(w.value)} aria-label={w.long} title={w.long}
              className={cx(s.pill, s.dayPill, rule.days.includes(w.value) && s.pillOn)} onClick={() => toggleDay(w.value)}>
              {w.short}
            </button>
          ))}
        </div>
      )}
      {rule && <div className={s.repeatNote}>{describeRule(rule)} · missed days are cleared</div>}
    </div>
  );
}
