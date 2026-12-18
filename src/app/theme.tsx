import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "../lib/settings";

export type ThemePref = "light" | "dark" | "system";
interface ThemeApi { pref: ThemePref; resolved: "light" | "dark"; setPref: (p: ThemePref) => void }
const ThemeContext = createContext<ThemeApi | null>(null);

const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [pref, setPrefState] = useState<ThemePref>("system");
  const [systemDark, setSystemDark] = useState(media().matches);

  useEffect(() => { getSetting<ThemePref>("theme", "system").then(setPrefState); }, []);
  useEffect(() => {
    const m = media();
    const fn = () => setSystemDark(m.matches);
    m.addEventListener("change", fn);
    return () => m.removeEventListener("change", fn);
  }, []);

  const resolved = pref === "system" ? (systemDark ? "dark" : "light") : pref;
  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    // Native title bar follows the theme: pure black caption in dark, white in light.
    invoke("set_titlebar_theme", { dark: resolved === "dark" }).catch(() => {});
  }, [resolved]);

  const setPref = (p: ThemePref) => { setPrefState(p); setSetting("theme", p); };
  return <ThemeContext.Provider value={{ pref, resolved, setPref }}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeApi {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme outside ThemeProvider");
  return ctx;
}
