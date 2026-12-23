/**
 * Picking another day in the day strip: the contents that change (tasks list, timeline, summary) fade in quickly,
 * keyed by the day. Only opacity, on inner elements, so card frames never move or resize.
 * Interruptible: a new pick restarts from the element's current opacity, never from a jump.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { dur, useMotionLevel } from "../../lib/motion";

/** Last day each slot showed, kept across remounts (today and a picked day render different Tasks card trees). */
const lastDay = new Map<string, string>();

/** How dim the new contents start: low enough to read as a change, high enough not to blink. */
const FROM = 0.25;

export function useDayFade<T extends HTMLElement>(slot: string, day: string): RefObject<T | null> {
  const ref = useRef<T>(null);
  const { level } = useMotionLevel();
  useLayoutEffect(() => {
    const prev = lastDay.get(slot);
    lastDay.set(slot, day);
    const el = ref.current;
    if (!el || prev === undefined || prev === day || level === "off") return;
    const running = el.getAnimations().find((a) => a.id === "day-fade");
    // Mid-fade: carry on from where it is (no dip back down); otherwise start dim.
    const from = running ? Number(getComputedStyle(el).opacity) : FROM;
    running?.cancel();
    const a = el.animate([{ opacity: from }, { opacity: 1 }], { duration: dur.quick * 1000, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    a.id = "day-fade";
  }, [slot, day, level]);
  return ref;
}
