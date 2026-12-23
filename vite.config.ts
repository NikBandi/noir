import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  // CSS modules scope class AND keyframe names per file. The shared motion vocabulary in src/styles/motion.css
  // (m-fade, m-pop, m-rise, m-strike, m-row, m-origin) must stay global, or `animation: m-fade` inside a module
  // silently points at a renamed keyframe that doesn't exist and the element pops in instead of fading.
  css: {
    modules: {
      generateScopedName: (name: string, filename: string) => {
        if (/^m-[a-z]+$/.test(name)) return name;
        let h = 0;
        for (const c of filename.replace(/\\/g, "/").replace(/\?.*$/, "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        return `_${name}_${h.toString(36).slice(0, 6)}`;
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
