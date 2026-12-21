/** Detail panel "Repeat" row: Off / Daily / Weekly / Monthly / Yearly / chosen days, with a plain summary. */
import { useEffect, useState } from "react";
import { cx } from "../../components/ui";
import { toast } from "../../app/contextMenu";
import { todayKey } from "../../lib/dates";
import type { Todo } from "./repo";
import { getRepeat, setTaskRepeat } from "./repeats";
import { REPEAT_OPTIONS, WEEKDAYS, describeRule, type RepeatFreq, type RepeatRule } from "./repeatRule";
import s from "./DetailPanel.module.css";

export function DetailRepeat({ task }: { task: Todo }) {
  const [rule, setRule] = useState<RepeatRule | null>(null);
  useEffect(() => {
    let live = true;
    if (!task.repeat_id) { setRule(null); return; }
    getRepeat(task.repeat_id).then((r) => { if (live) setRule(r); }).catch(console.error);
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

  return (
    <div className={s.repeat}>
      <div className={s.prioGroup} role="radiogroup" aria-label="Repeat">
        {REPEAT_OPTIONS.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={current === o.value}
            className={cx(s.prio, current === o.value && s.prioOn)} onClick={() => { if (current !== o.value) pick(o.value); }}>
            {o.label}
          </button>
        ))}
      </div>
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
