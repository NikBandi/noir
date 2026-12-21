/**
 * Theme catalogue. Each theme maps a published palette (Monkeytype themes, VS Code / editor schemes,
 * all MIT/open-source) onto Noir's tokens. Noir Light/Dark are paper and warm ink with one lamplight amber accent,
 * used sparingly (selection, primary action, today, the focus moon). Only Noir themes get the paper grain (global.css).
 */
import { contrastRatio, hexToRgb, isDarkHex, readableOn } from "../../../lib/palette";

export const TOKEN_KEYS = ["bg", "surface", "line", "fg", "muted", "strongMuted", "accent", "accentFg"] as const;
export type TokenKey = (typeof TOKEN_KEYS)[number];
export type ThemeColors = Record<TokenKey, string>;

export interface Theme {
  id: string;
  name: string;
  group: "Noir" | "Monkeytype" | "Editor" | "Custom";
  colors: ThemeColors;
}

export const TOKEN_LABELS: Record<TokenKey, string> = {
  bg: "Background", surface: "Surface", line: "Lines", fg: "Text", muted: "Muted text",
  strongMuted: "Secondary text", accent: "Accent", accentFg: "Text on accent",
};

/** CSS custom property each token writes to. */
export const TOKEN_VARS: Record<TokenKey, string> = {
  bg: "--bg", surface: "--surface", line: "--line", fg: "--fg", muted: "--muted",
  strongMuted: "--strong-muted", accent: "--accent", accentFg: "--accent-fg",
};

const t = (id: string, name: string, group: Theme["group"], c: [string, string, string, string, string, string, string, string]): Theme => ({
  id, name, group,
  colors: { bg: c[0], surface: c[1], line: c[2], fg: c[3], muted: c[4], strongMuted: c[5], accent: c[6], accentFg: c[7] },
});

//                                               bg         surface    line       fg         muted      strong     accent     accentFg
const PALETTES: Theme[] = [
  t("noir-light",       "Noir Light",       "Noir",       ["#f6f3ee", "#ede9e2", "#e0dad0", "#1c1a17", "#7f776b", "#4d473f", "#94601f", "#ffffff"]),
  t("noir-dark",        "Noir Dark",        "Noir",       ["#121110", "#1b1a18", "#2a2825", "#ece8e1", "#8a847b", "#bcb6ac", "#e0a85a", "#121110"]),
  t("raven",            "Raven",            "Noir",       ["#000000", "#0d0d0d", "#1c1c1c", "#ededed", "#888888", "#b4b4b4", "#f5f5f5", "#000000"]),
  // Monkeytype (bg / sub-alt / sub / text / main)
  t("serika-dark",      "Serika Dark",      "Monkeytype", ["#323437", "#2c2e31", "#3e4044", "#d1d0c5", "#646669", "#a3a29a", "#e2b714", "#323437"]),
  t("serika",           "Serika",           "Monkeytype", ["#e1e1e3", "#d1d3d8", "#c4c6cb", "#323437", "#aaaeb3", "#5a5c60", "#e2b714", "#323437"]),
  t("botanical",        "Botanical",        "Monkeytype", ["#3d5450", "#465e5a", "#567069", "#eaf1f3", "#a9bebb", "#cfdcdc", "#abc6c4", "#2f3b39"]),
  t("8008",             "8008",             "Monkeytype", ["#333a45", "#2e343d", "#454d5a", "#e9ecf0", "#939eae", "#c4cad3", "#f44c7f", "#ffffff"]),
  t("carbon",           "Carbon",           "Monkeytype", ["#313131", "#2b2b2b", "#424242", "#f5e6c8", "#616161", "#bdb19a", "#f66e0d", "#1f1f1f"]),
  t("miami-nights",     "Miami Nights",     "Monkeytype", ["#18181a", "#202022", "#2c2c30", "#ffffff", "#47bac0", "#b9b9c0", "#e4609b", "#18181a"]),
  t("olivia",           "Olivia",           "Monkeytype", ["#1c1b1d", "#262527", "#3a3537", "#f2efed", "#7a6a6a", "#c9bfbb", "#deaf9d", "#1c1b1d"]),
  t("paper",            "Paper",            "Monkeytype", ["#eeeeee", "#e2e2e2", "#d4d4d4", "#444444", "#9a9a9a", "#5e5e5e", "#444444", "#eeeeee"]),
  t("milkshake",        "Milkshake",        "Monkeytype", ["#ffffff", "#f5f3f7", "#e6e1ea", "#212b43", "#8e94a6", "#4b5470", "#212b43", "#ffffff"]),
  // Editor schemes
  t("dracula",          "Dracula",          "Editor",     ["#282a36", "#343746", "#44475a", "#f8f8f2", "#6272a4", "#bfbfbf", "#bd93f9", "#282a36"]),
  t("nord",             "Nord",             "Editor",     ["#2e3440", "#3b4252", "#434c5e", "#eceff4", "#7b88a1", "#d8dee9", "#88c0d0", "#2e3440"]),
  t("catppuccin-latte", "Catppuccin Latte", "Editor",     ["#eff1f5", "#e6e9ef", "#ccd0da", "#4c4f69", "#8c8fa1", "#5c5f77", "#8839ef", "#eff1f5"]),
  t("catppuccin-mocha", "Catppuccin Mocha", "Editor",     ["#1e1e2e", "#313244", "#45475a", "#cdd6f4", "#7f849c", "#bac2de", "#cba6f7", "#1e1e2e"]),
  t("gruvbox-dark",     "Gruvbox Dark",     "Editor",     ["#282828", "#3c3836", "#504945", "#ebdbb2", "#928374", "#d5c4a1", "#fabd2f", "#282828"]),
  t("tokyo-night",      "Tokyo Night",      "Editor",     ["#1a1b26", "#24283b", "#292e42", "#c0caf5", "#565f89", "#a9b1d6", "#7aa2f7", "#1a1b26"]),
  t("one-dark",         "One Dark",         "Editor",     ["#282c34", "#2c313a", "#3e4451", "#abb2bf", "#5c6370", "#9da5b4", "#61afef", "#282c34"]),
  t("solarized-light",  "Solarized Light",  "Editor",     ["#fdf6e3", "#eee8d5", "#e0d9c3", "#586e75", "#93a1a1", "#657b83", "#268bd2", "#fdf6e3"]),
  t("solarized-dark",   "Solarized Dark",   "Editor",     ["#002b36", "#073642", "#0f4350", "#93a1a1", "#586e75", "#839496", "#268bd2", "#fdf6e3"]),
  t("monokai",          "Monokai",          "Editor",     ["#272822", "#3e3d32", "#49483e", "#f8f8f2", "#75715e", "#cfcfc2", "#a6e22e", "#272822"]),
  t("github-dark",      "GitHub Dark",      "Editor",     ["#0d1117", "#161b22", "#30363d", "#e6edf3", "#7d8590", "#c9d1d9", "#2f81f7", "#ffffff"]),
  t("github-light",     "GitHub Light",     "Editor",     ["#ffffff", "#f6f8fa", "#d0d7de", "#1f2328", "#656d76", "#424a53", "#0969da", "#ffffff"]),
  t("rose-pine",        "Rosé Pine",        "Editor",     ["#191724", "#1f1d2e", "#26233a", "#e0def4", "#6e6a86", "#908caa", "#c4a7e7", "#191724"]),
  // More light schemes
  t("rose-pine-dawn",   "Rosé Pine Dawn",   "Editor",     ["#faf4ed", "#f2e9e1", "#dfdad9", "#575279", "#9893a5", "#797593", "#907aa9", "#faf4ed"]),
  t("gruvbox-light",    "Gruvbox Light",    "Editor",     ["#fbf1c7", "#f2e5bc", "#d5c4a1", "#3c3836", "#928374", "#665c54", "#af3a03", "#fbf1c7"]),
  t("one-light",        "One Light",        "Editor",     ["#fafafa", "#f0f0f1", "#e5e5e6", "#383a42", "#a0a1a7", "#696c77", "#4078f2", "#ffffff"]),
  t("tokyo-night-day",  "Tokyo Night Day",  "Editor",     ["#e1e2e7", "#d5d6db", "#c4c8da", "#3760bf", "#8990b3", "#6172b0", "#2e7de9", "#ffffff"]),
  t("ayu-light",        "Ayu Light",        "Editor",     ["#fcfcfc", "#f3f4f5", "#e7e8e9", "#5c6166", "#8a9199", "#6c7680", "#fa8d3e", "#ffffff"]),
  t("everforest-light", "Everforest Light", "Editor",     ["#fdf6e3", "#f4f0d9", "#e6e2cc", "#5c6a72", "#939f91", "#708089", "#8da101", "#fdf6e3"]),
  t("nord-light",       "Nord Light",       "Editor",     ["#eceff4", "#e5e9f0", "#d8dee9", "#2e3440", "#7b88a1", "#4c566a", "#5e81ac", "#ffffff"]),
];

/**
 * Built-in palettes are tuned for legibility: each token that misses its WCAG target is walked toward the theme's
 * own text colour (or the better of black/white for text on the accent), so a theme keeps its character but secondary
 * text, the accent, focus and dividers stay readable on both the page and cards.
 */
function legible(th: Theme): Theme {
  const c = { ...th.colors };
  const worst = (x: string) => Math.min(contrastRatio(x, c.bg), contrastRatio(x, c.surface));
  // Walk toward the theme's text colour; past it, toward black or white (whichever the page needs).
  const extreme = isDarkHex(c.bg) ? "#ffffff" : "#000000";
  const lift = (x: string, ratio: number) => {
    for (let t = 0; t <= 1.0001; t += 0.02) { const m = mixHex(x, c.fg, t); if (worst(m) >= ratio) return m; }
    for (let t = 0; t <= 1.0001; t += 0.02) { const m = mixHex(c.fg, extreme, t); if (worst(m) >= ratio) return m; }
    return extreme;
  };
  c.muted = lift(c.muted, 4.5);
  c.strongMuted = lift(c.strongMuted, 7);
  // Monochrome palettes (accent = text) stay monochrome; otherwise the accent must read as a mark on the page.
  if (c.accent !== c.fg) c.accent = lift(c.accent, 3);
  // Text on the accent: the palette's own choice if it reads, else its page or text colour, else white/black.
  const onAccent = [c.accentFg, c.bg, c.fg, "#ffffff", "#000000"];
  c.accentFg = onAccent.find((x) => contrastRatio(x, c.accent) >= 4.5)
    ?? onAccent.reduce((p, x) => (contrastRatio(x, c.accent) > contrastRatio(p, c.accent) ? x : p));
  for (let t = 0; contrastRatio(c.line, c.bg) < 1.3 && t <= 0.5; t += 0.02) c.line = mixHex(th.colors.line, c.fg, t);
  return { ...th, colors: c };
}

export const BUILTIN_THEMES: Theme[] = PALETTES.map(legible);

export const DEFAULT_LIGHT = "noir-light";
export const DEFAULT_DARK = "raven";
/** The main theme: what a fresh install opens in. */
export const MAIN_THEME = "raven";

export const themeIsDark = (th: Theme) => isDarkHex(th.colors.bg);

const HEX = /^#[0-9a-f]{6}$/i;

/** Short share string: base64 of `{n, c:[8 hex without #]}`. */
export function exportTheme(th: Theme): string {
  const json = JSON.stringify({ n: th.name, c: TOKEN_KEYS.map((k) => th.colors[k].slice(1)) });
  return "noir1:" + btoa(unescape(encodeURIComponent(json)));
}

export function importTheme(code: string): Omit<Theme, "id" | "group"> | null {
  try {
    const raw = code.trim().replace(/^noir1:/, "");
    const o = JSON.parse(decodeURIComponent(escape(atob(raw)))) as { n?: unknown; c?: unknown };
    if (!Array.isArray(o.c) || o.c.length !== TOKEN_KEYS.length) return null;
    const hex = o.c.map((x) => "#" + String(x).replace(/^#/, ""));
    if (!hex.every((h) => HEX.test(h))) return null;
    const colors = Object.fromEntries(TOKEN_KEYS.map((k, i) => [k, hex[i].toLowerCase()])) as ThemeColors;
    return { name: typeof o.n === "string" && o.n.trim() ? o.n.trim().slice(0, 40) : "Imported", colors };
  } catch {
    return null;
  }
}

export const isValidTheme = (x: unknown): x is Theme => {
  const th = x as Theme;
  return !!th && typeof th.id === "string" && typeof th.name === "string" && !!th.colors &&
    TOKEN_KEYS.every((k) => typeof th.colors[k] === "string" && HEX.test(th.colors[k]));
};

/* ---- Derivation: a coherent theme from three picks (background, text, accent) ---- */


export const PRIMARY_KEYS = ["bg", "fg", "accent"] as const satisfies readonly TokenKey[];
export const SECONDARY_KEYS = TOKEN_KEYS.filter((k) => !(PRIMARY_KEYS as readonly TokenKey[]).includes(k));

function toHex(rgb: number[]): string { // a declaration: the theme table above calls mixHex while the module loads
  return "#" + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
}

/** Linear mix: t = 0 → a, t = 1 → b. */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a), y = hexToRgb(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
}

/** Walk `from` toward `to` until it clears `ratio` against `bg` (or reaches `to`). */
function ensureContrast(c: string, to: string, bg: string, ratio: number): string {
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const m = mixHex(c, to, t);
    if (contrastRatio(m, bg) >= ratio) return m;
  }
  return to;
}

/** Secondary tokens from the three primaries, keeping text readable on the background. */
export function deriveColors(bg: string, fg: string, accent: string): ThemeColors {
  // Text stays exactly as picked (the editor warns on low contrast); only derived tokens are adjusted.
  const ink = fg;
  return {
    bg,
    fg: ink,
    accent,
    surface: mixHex(bg, ink, isDarkHex(bg) ? 0.07 : 0.035),
    line: mixHex(bg, ink, isDarkHex(bg) ? 0.15 : 0.1),
    muted: ensureContrast(mixHex(ink, bg, 0.5), ink, bg, 4.5),
    strongMuted: ensureContrast(mixHex(ink, bg, 0.25), ink, bg, 7),
    accentFg: readableOn(accent),
  };
}
