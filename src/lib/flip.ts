/**
 * Horizontal FLIP for a region whose width changes (a sidebar or column collapsing beside it).
 *
 * Translating the whole region by the panel's width is only right for left-anchored content: anything centred
 * (the note editor, narrow pages) really moves by half that, so it would jump the other way on the first frame.
 * Instead: record where each block starts, let the layout change once, then glide every block from its own
 * old position. Only the outermost block that moved differently from its parent gets an animation, so nested
 * content rides along. Transform-only (compositor), composited on top of any transform the element already has.
 */

export type FlipSnapshot = Map<Element, number>;

// Deep enough for spread rows inside a page (Today's day strip sits 8 levels below <main>): each item moves by its
// own amount when the row widens. Measured: 10 levels is at most ~190 elements and ~1 ms on the heaviest screen.
const MAX_DEPTH = 10;
const MIN_WIDTH = 24;

/** Record the left edge of `root` and its sizeable descendants. Call before the layout changes. */
export function captureLefts(root: Element): FlipSnapshot {
  const snap: FlipSnapshot = new Map();
  const walk = (el: Element, depth: number) => {
    const r = el.getBoundingClientRect();
    if (r.width < MIN_WIDTH && el !== root) return;
    snap.set(el, r.left);
    if (depth < MAX_DEPTH) for (const c of el.children) walk(c, depth + 1);
  };
  walk(root, 0);
  return snap;
}

/**
 * After the layout changed, glide `root` and every descendant that moved differently from its parent back from
 * where it was. Returns the animations so a caller can cancel them if it is interrupted again.
 */
export function glideFromLefts(root: Element, before: FlipSnapshot, timing: KeyframeAnimationOptions): Animation[] {
  const anims: Animation[] = [];
  const glide = (el: Element, dx: number) => {
    if (Math.abs(dx) < 0.5) return;
    anims.push(el.animate([{ transform: `translateX(${dx}px)` }, { transform: "translateX(0)" }], { ...timing, composite: "add" }));
  };
  // Measure every new position first: starting a parent's glide would shift its children's rects mid-walk.
  const plan: [Element, number][] = [];
  const walk = (el: Element, parentShift: number, depth: number) => {
    const was = before.get(el);
    if (was === undefined) return; // new or tiny: it fades with its own entrance
    const shift = was - el.getBoundingClientRect().left; // total visual correction this element needs
    const own = shift - parentShift;
    if (Math.abs(own) > 1) plan.push([el, own]);
    const applied = Math.abs(own) > 1 ? shift : parentShift;
    if (depth < MAX_DEPTH) for (const c of el.children) walk(c, applied, depth + 1);
  };
  walk(root, 0, 0);
  for (const [el, dx] of plan) glide(el, dx);
  return anims;
}

/** Cancel the glides this module started (not other animations, e.g. a CSS transition). */
export function cancelGlides(anims: Animation[]) {
  for (const a of anims) a.cancel();
  anims.length = 0;
}
