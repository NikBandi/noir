import css from "./caret.module.css";
import { SPRING_OMEGA, getCaretSmoothness } from "./caretSetting";

export const HOST_CLASS = "noir-smooth-caret-host";
const BLINK_AFTER = 500;
/** Moves farther than this (Ctrl+End, a click far away) jump instead of swooshing across the page. */
const JUMP_DISTANCE = 300;

/** No glide under prefers-reduced-motion or <html data-motion="off|reduced">. */
export function motionAllowed(): boolean {
  const m = document.documentElement.dataset.motion;
  if (m === "off" || m === "reduced") return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** One axis of a critically damped spring (bounce 0): position, velocity, target. */
interface Axis { p: number; v: number; t: number }
const axis = (): Axis => ({ p: 0, v: 0, t: 0 });

/**
 * Advances a critically damped spring by `dt` seconds using the exact solution, so it's stable at any
 * frame rate and keeps its velocity when the target moves mid-flight (retargeting never restarts it).
 */
function stepAxis(a: Axis, omega: number, dt: number) {
  const x0 = a.p - a.t;
  const k = a.v + omega * x0;
  const e = Math.exp(-omega * dt);
  a.p = a.t + (x0 + k * dt) * e;
  a.v = (a.v - omega * k * dt) * e;
}
const settled = (a: Axis) => Math.abs(a.p - a.t) < 0.05 && Math.abs(a.v) < 2;
const snap = (a: Axis) => { a.p = a.t; a.v = 0; };

/**
 * A single fixed-position caret element. Callers measure (once per frame) and call `place`; this
 * glides toward the newest target on its own rAF loop, writing only transform + height.
 */
export class CaretOverlay {
  private el: HTMLDivElement;
  private shown = false;
  private idle: number | undefined;
  private x = axis();
  private y = axis();
  private h = axis();
  private raf = 0;
  private last = 0;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = css.caret;
    this.el.setAttribute("aria-hidden", "true");
    document.body.appendChild(this.el);
  }

  /** Viewport coords of the caret's top-left. `instant` skips the glide (scroll, resize, first show). */
  place(x: number, y: number, h: number, instant = false) {
    const { x: ax, y: ay, h: ah } = this;
    ax.t = x; ay.t = y; ah.t = Math.max(2, h);
    const omega = SPRING_OMEGA[getCaretSmoothness()];
    const far = Math.hypot(x - ax.p, y - ay.p) > JUMP_DISTANCE;
    if (!this.shown || instant || far || !omega || !motionAllowed()) {
      snap(ax); snap(ay); snap(ah);
      this.stop();
      this.write();
    } else if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
    if (!this.shown) { this.shown = true; this.el.classList.add(css.visible); this.activity(); }
  }

  private tick = (now: number) => {
    this.raf = 0;
    // Clamp long gaps (a background tab, a stalled frame) so the caret never teleports past its target.
    const dt = Math.min(now - this.last, 48) / 1000;
    this.last = now;
    const omega = SPRING_OMEGA[getCaretSmoothness()] || 1e4;
    const axes = [this.x, this.y, this.h];
    for (const a of axes) stepAxis(a, omega, dt);
    const done = axes.every(settled);
    if (done) axes.forEach(snap);
    this.write();
    if (!done) this.raf = requestAnimationFrame(this.tick);
  };

  private write() {
    const dpr = window.devicePixelRatio || 1;
    const moving = this.raf !== 0 || !settled(this.x) || !settled(this.y);
    // Sub-pixel while gliding; device-pixel aligned at rest so the bar stays crisp.
    const r = (v: number) => (moving ? v : Math.round(v * dpr) / dpr);
    this.el.style.transform = `translate3d(${r(this.x.p)}px, ${r(this.y.p)}px, 0)`;
    this.el.style.height = `${r(this.h.p)}px`;
  }

  private stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  hide() {
    if (!this.shown) return;
    this.shown = false;
    this.stop();
    this.el.classList.remove(css.visible, css.blink);
  }

  /** Typing or moving: stay solid, blink again once idle. */
  activity() {
    this.el.classList.remove(css.blink);
    window.clearTimeout(this.idle);
    this.idle = window.setTimeout(() => { if (this.shown) this.el.classList.add(css.blink); }, BLINK_AFTER);
  }

  destroy() {
    window.clearTimeout(this.idle);
    this.stop();
    this.el.remove();
  }
}
