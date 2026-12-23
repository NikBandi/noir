/**
 * The completion moment: when a task is ticked with the pointer, its strike-through draws and the box fills
 * first, then it moves to Done. Two ways to get there:
 *   - views that can keep a done row in place (Minimal, Today's tasks, subtasks) write at once and hold the row
 *     for COMPLETE_MS with useSettle;
 *   - stage buttons on cards that live in per-stage columns (Board, Lanes, Week) can't keep the card in its old
 *     column, so the write itself waits COMPLETE_MS (scheduleDone) while the card shows done.
 * Keyboard ticks and reduced / off motion skip the wait: they're instant. Any other stage pick cancels a wait.
 */
import { useSyncExternalStore } from "react";

/** Strike draw (~180ms) plus a beat to see it (~200ms). */
export const COMPLETE_MS = 380;

/* ---- last input modality: a tick from the keyboard never waits ---- */
let keyboard = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", () => { keyboard = true; }, true);
  window.addEventListener("pointerdown", () => { keyboard = false; }, true);
}
export const lastInputWasKeyboard = () => keyboard;

/** True when the completion moment should be skipped (motion Reduced / Off, or the OS asks for less motion). */
export function completeInstantly(): boolean {
  const level = document.documentElement.dataset.motion;
  return keyboard || (!!level && level !== "full") || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ---- tasks whose "done" write is waiting ---- */
const pending = new Map<string, number>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** Write `write` after COMPLETE_MS; the task reads as done meanwhile (usePendingDone). */
export function scheduleDone(id: string, write: () => Promise<void>) {
  if (pending.has(id)) return;
  pending.set(id, window.setTimeout(() => {
    // Leave the flag up until the write lands, so the card doesn't flick back to "not done" for a frame.
    void write().catch(console.error).finally(() => { pending.delete(id); emit(); });
  }, COMPLETE_MS));
  emit();
}

/** Cancel a waiting "done" write. Returns true when one was waiting. */
export function cancelDone(id: string): boolean {
  const t = pending.get(id);
  if (t === undefined) return false;
  window.clearTimeout(t);
  pending.delete(id);
  emit();
  return true;
}

export function usePendingDone(id: string): boolean {
  return useSyncExternalStore(subscribe, () => pending.has(id));
}
