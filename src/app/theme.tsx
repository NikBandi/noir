import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShortcut } from "./shortcuts";
import { invoke } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "../lib/settings";
import {
  BUILTIN_THEMES, DEFAULT_DARK, DEFAULT_LIGHT, MAIN_THEME, TOKEN_KEYS, TOKEN_VARS, isValidTheme, themeIsDark, type Theme,
} from "../features/settings/theme/themes";

/** Legacy pref kept for callers; "system" or a theme id is the real selection now. */
export type ThemePref = "light" | "dark" | "system";
export const SYSTEM = "system";

interface ThemeApi {
  /** Active selection: a theme id or "system". */
  active: string;
  /** The theme actually applied right now. */
  theme: Theme;
  resolved: "light" | "dark";
  themes: Theme[];
  custom: Theme[];
  systemPair: { light: string; dark: string };
  setActive: (id: string) => void;
  setSystemPair: (p: { light: string; dark: string }) => void;
  saveCustom: (th: Theme) => void;
  deleteCustom: (id: string) => void;
  /** Back-compat with the old light/dark/system toggle. */
  pref: ThemePref;
  setPref: (p: ThemePref) => void;
}
const ThemeContext = createContext<ThemeApi | null>(null);

const KEY_ACTIVE = "theme.active";
const KEY_RAVEN_ONCE = "theme.ravenMain";
const KEY_CUSTOM = "themes.custom";
const KEY_SYSTEM = "theme.system";
const LEGACY_KEY = "theme";

const media = () => window.matchMedia("(prefers-color-scheme: dark)");
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** localStorage copy of the last applied theme, so startup can paint it before settings load (no flash). */
const CACHE_KEY = "noir.theme.cache";

function writeVars(th: Theme) {
  const root = document.documentElement;
  const dark = themeIsDark(th);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.themeId = th.id;
  for (const k of TOKEN_KEYS) root.style.setProperty(TOKEN_VARS[k], th.colors[k]);
  root.style.setProperty("--inverse-bg", th.colors.fg);
  root.style.setProperty("--inverse-fg", th.colors.bg);
  // Native caption = theme bg, caption text = theme fg.
  invoke("set_titlebar_colors", { bg: th.colors.bg, fg: th.colors.fg, dark }).catch(() => {
    invoke("set_titlebar_theme", { dark }).catch(() => {});
  });
}

function applyToDocument(th: Theme, animate: boolean) {
  const root = document.documentElement;
  if (animate && !reducedMotion()) {
    root.setAttribute("data-theme-switching", "");
    window.clearTimeout((applyToDocument as { t?: number }).t);
    (applyToDocument as { t?: number }).t = window.setTimeout(() => root.removeAttribute("data-theme-switching"), 260);
  }
  writeVars(th);
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(th)); } catch { /* storage full/disabled: next launch just flashes */ }
}

/** Call before the first render (main.tsx): paints the last-used theme synchronously, titlebar included. */
export function applyCachedTheme(): void {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const th: unknown = raw ? JSON.parse(raw) : null;
    if (isValidTheme(th)) writeVars(th);
  } catch { /* corrupt cache: ignore */ }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [active, setActiveState] = useState<string>(SYSTEM);
  const [custom, setCustom] = useState<Theme[]>([]);
  const [systemPair, setSystemPairState] = useState({ light: DEFAULT_LIGHT, dark: DEFAULT_DARK });
  const [systemDark, setSystemDark] = useState(media().matches);
  /** Saved settings have been read; until then keep the cached theme main.tsx painted. */
  const [ready, setReady] = useState(false);
  /** The real theme has been applied once; later changes crossfade. */
  const loaded = useRef(false);

  useEffect(() => {
    (async () => {
      const [a, c, sp] = await Promise.all([
        getSetting<string | null>(KEY_ACTIVE, null),
        getSetting<unknown[]>(KEY_CUSTOM, []),
        getSetting<{ light: string; dark: string } | null>(KEY_SYSTEM, null),
      ]);
      let act = a;
      if (!act) {
        // Migrate the old light/dark/system setting; a fresh install starts on the main theme.
        const legacy = await getSetting<ThemePref | null>(LEGACY_KEY, null);
        act = legacy === "light" ? DEFAULT_LIGHT : legacy === "dark" ? DEFAULT_DARK : legacy === "system" ? SYSTEM : MAIN_THEME;
        await setSetting(KEY_ACTIVE, act);
      }
      // Raven became the main theme: switch everyone to it once. Later picks are kept.
      if (!(await getSetting<boolean>(KEY_RAVEN_ONCE, false))) {
        act = MAIN_THEME;
        // The flag goes only after the theme is saved, so a failed write can't make the switch run again later
        // and override a theme picked since.
        await setSetting(KEY_ACTIVE, act);
        await setSetting(KEY_RAVEN_ONCE, true);
      }
      setCustom(Array.isArray(c) ? c.filter(isValidTheme).map((x) => ({ ...x, group: "Custom" as const })) : []);
      if (sp && typeof sp.light === "string" && typeof sp.dark === "string") setSystemPairState(sp);
      setActiveState(act);
    })().catch(() => {}).finally(() => setReady(true));
  }, []);

  useEffect(() => {
    const m = media();
    const fn = () => setSystemDark(m.matches);
    m.addEventListener("change", fn);
    return () => m.removeEventListener("change", fn);
  }, []);

  const themes = useMemo(() => [...BUILTIN_THEMES, ...custom], [custom]);
  const find = useCallback((id: string) => themes.find((x) => x.id === id), [themes]);
  const theme =
    (active === SYSTEM
      ? find(systemDark ? systemPair.dark : systemPair.light) ?? find(systemDark ? DEFAULT_DARK : DEFAULT_LIGHT)
      : find(active)) ?? BUILTIN_THEMES[systemDark ? 1 : 0];

  useEffect(() => {
    if (!ready) return;
    applyToDocument(theme, loaded.current);
    loaded.current = true;
  }, [theme, ready]);

  const setActive = (id: string) => { setActiveState(id); setSetting(KEY_ACTIVE, id).catch(console.error); };
  const setSystemPair = (p: { light: string; dark: string }) => { setSystemPairState(p); setSetting(KEY_SYSTEM, p).catch(console.error); };
  const persistCustom = (list: Theme[]) => { setCustom(list); setSetting(KEY_CUSTOM, list).catch(console.error); };
  const saveCustom = (th: Theme) => {
    const next = { ...th, group: "Custom" as const };
    persistCustom(custom.some((x) => x.id === th.id) ? custom.map((x) => (x.id === th.id ? next : x)) : [...custom, next]);
  };
  const deleteCustom = (id: string) => {
    persistCustom(custom.filter((x) => x.id !== id));
    if (active === id) setActive(themeIsDark(theme) ? DEFAULT_DARK : DEFAULT_LIGHT);
    if (systemPair.light === id || systemPair.dark === id)
      setSystemPair({ light: systemPair.light === id ? DEFAULT_LIGHT : systemPair.light, dark: systemPair.dark === id ? DEFAULT_DARK : systemPair.dark });
  };

  const resolved: "light" | "dark" = themeIsDark(theme) ? "dark" : "light";
  const pref: ThemePref = active === SYSTEM ? "system" : resolved;
  const setPref = (p: ThemePref) => setActive(p === "system" ? SYSTEM : p === "dark" ? DEFAULT_DARK : DEFAULT_LIGHT);

  // Ctrl+Shift+T cycles through all themes.
  const cycleRef = useRef<() => void>(() => {});
  cycleRef.current = () => {
    const i = themes.findIndex((x) => x.id === theme.id);
    setActive(themes[(i + 1) % themes.length].id);
  };
  useShortcut({
    id: "theme.cycle", keys: "Mod+Shift+T", label: "Next theme", group: "General", scope: "global", allowInInputs: true,
    run: () => cycleRef.current(),
  });

  return (
    <ThemeContext.Provider value={{ active, theme, resolved, themes, custom, systemPair, setActive, setSystemPair, saveCustom, deleteCustom, pref, setPref }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeApi {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme outside ThemeProvider");
  return ctx;
}
