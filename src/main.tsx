import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/global.css";
import { installInputCaret } from "./components/caret";
import { applyCachedTheme } from "./app/theme";

applyCachedTheme();
installInputCaret();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
