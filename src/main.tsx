import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/global.css";
import { installInputCaret } from "./components/caret";
import { applyCachedTheme } from "./app/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";

applyCachedTheme();
installInputCaret();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// The window is created hidden (tauri.conf.json) so it never shows the WebView's default white.
// Reveal it once the themed first frame has been painted.
requestAnimationFrame(() => requestAnimationFrame(() => {
  const w = getCurrentWindow();
  void w.show().then(() => w.setFocus()).catch(() => {});
}));
