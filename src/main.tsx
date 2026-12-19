import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/global.css";
import { installInputCaret } from "./components/caret";
import { applyCachedTheme } from "./app/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { launchedMinimized } from "./lib/native";

applyCachedTheme();
installInputCaret();

// Track input modality so focus rings only show for keyboard navigation.
document.documentElement.dataset.input = "pointer";
window.addEventListener("pointerdown", () => { document.documentElement.dataset.input = "pointer"; }, true);
window.addEventListener("keydown", (e) => {
  if (e.key === "Tab" || e.key.startsWith("Arrow")) document.documentElement.dataset.input = "keyboard";
}, true);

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
    if (minimized) return;
    const w = getCurrentWindow();
    return w.show().then(() => w.setFocus());
  }).catch(() => {});
}));
