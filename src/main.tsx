import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles/global.css";
import { installInputCaret } from "./components/caret";
import { applyCachedTheme } from "./app/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { launchedMinimized } from "./lib/native";
import { runDailyBackup, takeRestoreResult } from "./lib/backup";
import { parseRestoreResult } from "./lib/backupFormat";
import { toast } from "./app/contextMenu";
import { playIntro, skipIntro } from "./app/intro";
import { IS_MAC } from "./app/shortcuts";

applyCachedTheme();
installInputCaret();

// macOS: the title bar is an overlay (tauri.macos.conf.json), so the app leaves a strip at the top for the traffic
// lights, and that strip drags the window.
if (IS_MAC) {
  document.documentElement.dataset.platform = "mac";
  const strip = document.createElement("div");
  strip.className = "mac-titlebar";
  strip.setAttribute("data-tauri-drag-region", "");
  document.body.appendChild(strip);
}

// Track input modality so focus rings only show for keyboard navigation.
document.documentElement.dataset.input = "pointer";
window.addEventListener("pointerdown", () => { document.documentElement.dataset.input = "pointer"; }, true);
window.addEventListener("keydown", (e) => {
  if (e.key === "Tab" || e.key.startsWith("Arrow")) document.documentElement.dataset.input = "keyboard";
}, true);

// No sideways scrolling: drop horizontal wheel/trackpad scrolling unless something under the pointer genuinely scrolls
// sideways (none do today). Components with their own horizontal gestures (the Today day strip) handle the wheel
// themselves; preventDefault here doesn't stop their listeners.
const scrollsX = (el: Element | null): boolean => {
  for (; el && el !== document.documentElement; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
};
window.addEventListener("wheel", (e) => {
  const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) || (e.shiftKey && e.deltaY !== 0);
  if (sideways && !e.ctrlKey && !scrollsX(e.target as Element)) e.preventDefault();
}, { passive: false });

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// The window is created hidden (tauri.conf.json) so it never shows the WebView's default white.
// Reveal it once the themed first frame has been painted.
// A sign-in launch ("Start Noir with Windows", --minimized) stays hidden in the tray instead.
requestAnimationFrame(() => requestAnimationFrame(() => {
  void launchedMinimized().catch(() => false).then((minimized) => {
    if (minimized) {
      // Launched into the tray: hold the intro until the window is first shown.
      const onShow = () => { if (document.visibilityState === "visible") void playIntro(); };
      document.addEventListener("visibilitychange", onShow);
      window.addEventListener("focus", onShow);
      return;
    }
    const w = getCurrentWindow();
    return w.show().then(() => { void playIntro(); return w.setFocus(); });
  }).catch(() => { void playIntro(); });
}));

// Daily backup: shortly after launch (off the startup path), then re-checked hourly so a Noir left open for days
// still backs up each day. runDailyBackup does nothing if today's backup exists, and never throws.
// A restore applied (or failed) at startup: say so right away, not only when Settings > Backups is opened.
window.setTimeout(() => {
  void takeRestoreResult().then((raw) => {
    const r = parseRestoreResult(raw);
    if (r) toast(r.ok ? "Restored your backup" : "Couldn't restore the backup. Details in Settings > Backups.");
  });
}, 2_500);
window.setTimeout(() => { void runDailyBackup(); window.setInterval(() => void runDailyBackup(), 3_600_000); }, 20_000);

// Any key or click during the intro skips straight to the app, so it can never stand in the way.
for (const ev of ["pointerdown", "keydown"] as const) window.addEventListener(ev, skipIntro, { once: true, capture: true });
