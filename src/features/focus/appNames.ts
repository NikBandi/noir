/**
 * App blocklist names, per platform (mirrors `normalize_app` in src-tauri/src/blocker.rs and blocker_mac.rs;
 * Rust re-validates everything). Windows: a bare lowercase `name.exe`. macOS: a lowercase app or executable
 * name ("discord"), matched against the app bundle and executable of each running process.
 */

export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent || "");

/** Apps Noir never closes on macOS (same list as PROTECTED_APPS in blocker_mac.rs, abridged to what users type). */
const MAC_PROTECTED = new Set([
  "finder", "dock", "loginwindow", "windowserver", "systemuiserver", "launchd", "kernel_task", "controlcenter",
  "notificationcenter", "spotlight", "activity monitor", "system settings", "system preferences", "terminal",
  "iterm2", "iterm", "noir", "noir-blocker", "com.noir.blocker", "keychain access", "passwords",
]);

export function normalizeWindowsApp(raw: string): string | null {
  const base = raw.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  const name = base.endsWith(".exe") ? base : `${base}.exe`;
  return name.length > 4 && name.length <= 64 && /^[a-z0-9 ._\-+()]+\.exe$/.test(name) ? name : null;
}

export function normalizeMacApp(raw: string): string | null {
  const base = raw.trim().replace(/\/+$/, "").toLowerCase().split(/[\\/]/).pop() ?? "";
  const name = base.replace(/\.(app|exe)$/, "").trim();
  if (!name || name.length > 64 || /^\.+$/.test(name) || !/^[a-z0-9 ._\-+()]+$/.test(name)) return null;
  return MAC_PROTECTED.has(name) ? null : name;
}

export const normalizeApp = (raw: string, mac = IS_MAC): string | null => (mac ? normalizeMacApp(raw) : normalizeWindowsApp(raw));

/** Example shown in the app input. */
export const APP_PLACEHOLDER = IS_MAC ? "Discord" : "discord.exe";

/** Apps added by the Games preset. */
export const GAME_APPS = IS_MAC
  ? ["steam", "epic games launcher", "battle.net", "roblox", "riot client"]
  : ["steam.exe", "epicgameslauncher.exe", "battle.net.exe", "riotclientservices.exe", "robloxplayerbeta.exe"];
