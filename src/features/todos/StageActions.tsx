/**
 * Stage quick actions shared by TaskCard (Lanes, Board, Week) and MinimalView rows:
 * a three-button cluster (To do / In progress / Done) with the current stage pressed,
 * the stage glyphs used by column headers, and the focused-card keyboard shortcuts.
 *
 * Keys on a focused card: 1 / 2 / 3 set the stage, [ / ] step it back / forward.
 * TodosPage leaves digit keys alone while focus is on a card ([data-task-focus]).
 */
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactElement } from "react";
import { Circle, CircleCheck, Contrast, type LucideProps } from "lucide-react";
import { cx } from "../../components/ui";
import { WarmTooltip, WarmTooltipGroup } from "../../components/reactbits";
import { STAGES, updateTodo, type Stage, type Todo } from "./repo";
import { cancelDone, completeInstantly, scheduleDone, usePendingDone } from "./completing";
import s from "./StageActions.module.css";
import { sfx } from "../../lib/sfx";

/** Circle = To do, half-filled circle = In progress, check circle = Done. */
const ICONS: Record<Stage, (p: LucideProps) => ReactElement> = {
  todo: (p) => <Circle {...p} />,
  doing: (p) => <Contrast {...p} />,
  done: (p) => <CircleCheck {...p} />,
};

export function StageIcon({ stage, size = 14, className }: { stage: Stage; size?: number; className?: string }) {
  const Icon = ICONS[stage];
  return <Icon size={size} strokeWidth={2} className={className} aria-hidden />;
}

export const stageLabel = (stage: Stage) => STAGES.find((x) => x.value === stage)?.label ?? stage;

/** The stage a key asks for on a focused card, or null if the key isn't a stage shortcut. */
export function stageForKey(key: string, current: Stage): Stage | null {
  const i = STAGES.findIndex((x) => x.value === current);
  if (key === "1" || key === "2" || key === "3") return STAGES[Number(key) - 1].value;
  if (key === "[") return STAGES[Math.max(0, i - 1)].value;
  if (key === "]") return STAGES[Math.min(STAGES.length - 1, i + 1)].value;
  return null;
}

/**
 * After a stage change the card usually remounts in another cell, which drops focus to <body>.
 * Put keyboard focus back on the task's focusable element once it reappears (gives up after ~1 s;
 * never takes focus from another element).
 */
function refocusTask(id: string) {
  let frames = 0;
  const tick = () => {
    const active = document.activeElement;
    if (!active || active === document.body) {
      const el = document.querySelector<HTMLElement>(`[data-task-focus="${CSS.escape(id)}"]`);
      if (el) { el.focus(); return; }
    }
    if (++frames < 60) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export async function setStage(task: Todo, stage: Stage, viaKeyboard: boolean) {
  // Any pick cancels a waiting "done" (picking To do mid-moment is the undo).
  cancelDone(task.id);
  if (task.stage === stage) return;
  if (stage === "done") {
    sfx("tick");
    // Pointer: let the strike draw before the card leaves its column. Keyboard / reduced motion: at once.
    if (!viaKeyboard && !completeInstantly()) { scheduleDone(task.id, async () => { await updateTodo(task.id, { stage }); }); return; }
  }
  await updateTodo(task.id, { stage });
  if (viaKeyboard) refocusTask(task.id);
}

/**
 * Handle 1/2/3 and [/] for a focused card. Returns true when handled.
 * preventDefault() also tells TodosPage's window listener to skip its 1–4 view shortcuts.
 */
export function handleStageKey(e: KeyboardEvent, task: Todo): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return false;
  const next = stageForKey(e.key, task.stage);
  if (!next) return false;
  e.preventDefault();
  void setStage(task, next, true);
  return true;
}

const SHORTCUT: Record<Stage, string> = { todo: "1", doing: "2", done: "3" };
const stop = (e: PointerEvent | MouseEvent) => e.stopPropagation();

/**
 * The cluster. Swallows pointerdown / click / keydown so the card underneath doesn't open,
 * start a dnd-kit drag (listeners sit on the sortable wrapper) or start a SwipeRow swipe.
 */
export function StageActions({ task, size = "md", className }: { task: Todo; size?: "sm" | "md"; className?: string }) {
  const completing = usePendingDone(task.id);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab" || e.key === "Escape") return;
    // Space/Enter activate the focused button natively; don't let them reach the drag sensor.
    e.stopPropagation();
    handleStageKey(e, task);
  };
  return (
    <div role="group" aria-label={`Stage of ${task.title}`} className={cx(s.cluster, size === "sm" && s.sm, className)}
      onPointerDown={stop} onClick={stop} onDoubleClick={stop} onKeyDown={onKeyDown}>
      <WarmTooltipGroup>
        {STAGES.map((st) => {
          const on = completing ? st.value === "done" : task.stage === st.value;
          return (
            <WarmTooltip key={st.value} size="sm" content={on ? `${st.label} (current)` : `Move to ${st.label}`} shortcut={SHORTCUT[st.value]}>
              <button type="button" className={cx(s.btn, on && s.on)} aria-pressed={on} aria-label={st.label}
                onClick={(e) => void setStage(task, st.value, e.detail === 0)}>
                <StageIcon stage={st.value} size={size === "sm" ? 12 : 13} />
              </button>
            </WarmTooltip>
          );
        })}
      </WarmTooltipGroup>
    </div>
  );
}
