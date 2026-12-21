/**
 * Launch intro: the window opens on the theme's background with a small "noir" wordmark that sharpens in,
 * while the app mounts and loads behind it. Once ready (never sooner than MIN_MS, never later than MAX_MS)
 * the wordmark fades and the black layer dissolves over the app, which is already in place and does not move. Plays once per process start: never on tray re-opens.
 * A launch into the tray (--minimized) holds it until the window is first shown.
 * Timeline (full motion, ~2.5s): wordmark in 0–0.7s, hold while the app loads, then wordmark out and dissolve to 2.5s.
 * Only opacity and a few px of translate on the wordmark animate (compositor-only). Reduced motion: a short fade.
 */
const MIN_MS = 1800; // when the dissolve may begin
// (reduced motion skips the hold: it only needs loading to finish)
const MAX_MS = 2600; // ...and the latest it waits for loading

function motionLevel(): "full" | "reduced" | "off" {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return "reduced";
  try {
    const v = localStorage.getItem("noir.motionLevel");
    if (v === "reduced" || v === "off") return v;
  } catch { /* storage unavailable */ }
  return "full";
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Resolves once fonts are in and the first React tree has painted and gone idle. */
async function appReady(): Promise<void> {
  await Promise.race([document.fonts.ready.then(() => undefined), sleep(800)]);
  await nextFrame();
  await nextFrame();
  await new Promise<void>((r) => requestIdleCallback(() => r(), { timeout: 600 }));
}

/** Call right after the window is shown. Safe to call more than once: only the first call plays. */
let played = false;
export async function playIntro(): Promise<void> {
  if (played) return;
  played = true;
  const el = document.getElementById("intro");
  const root = document.getElementById("root");
  if (!el || !root) return;
  const level = motionLevel();
  if (level === "off") { el.remove(); return; }

  const start = performance.now();
  el.classList.add("intro-in");
  await Promise.race([appReady(), sleep(MAX_MS)]);
  const left = (level === "full" ? MIN_MS : 300) - (performance.now() - start);
  if (left > 0) await sleep(left);

  if (level === "reduced") el.classList.add("intro-quick");
  dismiss(el);
}

/** Fade the intro out and remove it when its own fade ends (the timer is only a failsafe). */
function dismiss(el: HTMLElement) {
  if (el.classList.contains("intro-out")) return;
  el.classList.add("intro-out");
  const remove = () => el.remove();
  el.addEventListener("transitionend", (e) => { if (e.target === el && e.propertyName === "opacity") remove(); });
  window.setTimeout(remove, 1200);
}

/** Skip straight to the app (any key or click during the intro). */
export function skipIntro() {
  const el = document.getElementById("intro");
  if (!el) return;
  played = true;
  el.classList.add("intro-quick");
  dismiss(el);
}
