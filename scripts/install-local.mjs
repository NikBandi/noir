#!/usr/bin/env node
/**
 * Build a signed release and install it over the local Noir in one step.
 *   npm run install:local            build + install (doesn't launch)
 *   npm run install:local -- --open  build + install + launch
 * Uses the updater key at %USERPROFILE%\.tauri\noir-updater.key (override with TAURI_SIGNING_PRIVATE_KEY_PATH).
 */
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const open = process.argv.includes("--open");
const keyPath = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || join(homedir(), ".tauri", "noir-updater.key");

const env = { ...process.env };
env.PATH = `${join(homedir(), ".cargo", "bin")};${env.PATH}`;
if (existsSync(keyPath)) {
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyPath, "utf8");
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
} else {
  console.warn(`! No signing key at ${keyPath}; building without updater signatures.`);
}

const t0 = Date.now();
const build = spawnSync("npm", ["run", "tauri", "build"], { cwd: root, env, stdio: "inherit", shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);

const nsisDir = join(root, "src-tauri", "target", "release", "bundle", "nsis");
const setup = readdirSync(nsisDir)
  .filter((f) => f.endsWith("-setup.exe"))
  .map((f) => join(nsisDir, f))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!setup) { console.error("No NSIS installer found."); process.exit(1); }

try { execFileSync("taskkill", ["/IM", "noir.exe", "/F"], { stdio: "ignore" }); } catch { /* not running */ }
const inst = spawnSync(setup, ["/S"], { stdio: "inherit" });
if (inst.status !== 0) { console.error(`Installer exited with ${inst.status}`); process.exit(inst.status ?? 1); }

console.log(`✓ Installed in ${Math.round((Date.now() - t0) / 1000)}s`);
if (open) {
  const exe = join(process.env.LOCALAPPDATA ?? "", "Noir", "noir.exe");
  spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
}
