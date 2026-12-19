/**
 * Temporary, uncommitted theme previews (hover a card, edit a draft). Writes the same CSS variables
 * ThemeProvider does, without persisting or touching the startup cache; `revertPreview` repaints the
 * real theme. The native titlebar is left alone for previews so hovering doesn't churn IPC.
 */
import { TOKEN_KEYS, TOKEN_VARS, themeIsDark, type Theme, type ThemeColors } from "./themes";

let switchTimer = 0;

function paint(colors: ThemeColors, crossfade: boolean) {
  const root = document.documentElement;
  if (crossfade && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    root.setAttribute("data-theme-switching", "");
    window.clearTimeout(switchTimer);
    switchTimer = window.setTimeout(() => root.removeAttribute("data-theme-switching"), 260);
  }
  root.dataset.theme = themeIsDark({ colors } as Theme) ? "dark" : "light";
  for (const k of TOKEN_KEYS) root.style.setProperty(TOKEN_VARS[k], colors[k]);
  root.style.setProperty("--inverse-bg", colors.fg);
  root.style.setProperty("--inverse-fg", colors.bg);
}

/** Paint `colors` app-wide. `crossfade` for discrete jumps (hover); off for continuous edits (color drag). */
export const previewColors = (colors: ThemeColors, crossfade = true) => paint(colors, crossfade);

/** Repaint the committed theme. */
export const revertPreview = (committed: Theme, crossfade = true) => paint(committed.colors, crossfade);
