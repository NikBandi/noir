import css from "./caret.module.css";

export const HOST_CLASS = "noir-smooth-caret-host";
const BLINK_AFTER = 530;

/** No glide under prefers-reduced-motion or <html data-motion="off|reduced">. */
export function motionAllowed(): boolean {
  const m = document.documentElement.dataset.motion;
  if (m === "off" || m === "reduced") return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** A single fixed-position caret element. Callers measure; this only draws. */
export class CaretOverlay {
  private el: HTMLDivElement;
  private shown = false;
  private idle: number | undefined;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = css.caret;
    this.el.setAttribute("aria-hidden", "true");
    document.body.appendChild(this.el);
  }

  /** Viewport coords of the caret's top-left. `instant` skips the glide (scroll, resize, first show). */
  place(x: number, y: number, h: number, instant = false) {
    const glide = this.shown && !instant && motionAllowed();
    this.el.classList.toggle(css.glide, glide);
    this.el.style.height = `${Math.max(2, Math.round(h))}px`;
    this.el.style.transform = `translate3d(${Math.round(x * 2) / 2}px, ${Math.round(y)}px, 0)`;
    if (!this.shown) { this.shown = true; this.el.classList.add(css.visible); this.activity(); }
  }

  hide() {
    if (!this.shown) return;
    this.shown = false;
    this.el.classList.remove(css.visible, css.blink, css.glide);
  }

  /** Typing or moving: stay solid, blink again once idle. */
  activity() {
    this.el.classList.remove(css.blink);
    window.clearTimeout(this.idle);
    this.idle = window.setTimeout(() => { if (this.shown) this.el.classList.add(css.blink); }, BLINK_AFTER);
  }

  destroy() {
    window.clearTimeout(this.idle);
    this.el.remove();
  }
}
