/**
 * A page that FLIP-glides content sideways (a sidebar or column toggling) moves text without a scroll, a resize
 * of the editor, or a window resize, so fixed-position overlays anchored to it (the caret, slash menu, selection
 * bubble) would stay where the text used to be. The page announces the glide; overlays re-measure every frame
 * until it ends.
 */
const EVENT = "noir:layout-glide";

/** Announce that content moves for the next `ms` milliseconds (0: it moved once, without a glide). */
export function announceLayoutGlide(ms: number) {
  window.dispatchEvent(new CustomEvent<number>(EVENT, { detail: ms }));
}

/** Call `frame` on every animation frame while a glide runs (and once after it ends). Returns an unsubscribe. */
export function onLayoutGlide(frame: () => void): () => void {
  let raf = 0;
  let until = 0;
  const tick = () => {
    raf = 0;
    frame();
    if (performance.now() < until) raf = requestAnimationFrame(tick);
  };
  const onGlide = (e: Event) => {
    until = Math.max(until, performance.now() + Math.max(0, (e as CustomEvent<number>).detail || 0) + 20);
    if (!raf) raf = requestAnimationFrame(tick);
  };
  window.addEventListener(EVENT, onGlide);
  return () => { window.removeEventListener(EVENT, onGlide); cancelAnimationFrame(raf); };
}
