/**
 * Site & app blocker hooks for focus sessions.
 * TODO(phase 3 — Blocker): implement via Rust commands: hosts-file entries between marker comments for sites,
 * a process watcher for blocklisted .exe names, and crash-safe cleanup on launch (SPEC §6).
 * Both calls are no-ops for now so the focus engine can call them at the right moments.
 */
import type { BlockerMode } from "./FocusContext";

let active: BlockerMode = "off";

/** Called when a focus phase starts (or resumes after an app restart) with a blocker mode other than "off". */
export async function startBlocking(mode: BlockerMode): Promise<void> {
  if (mode === "off") return stopBlocking();
  active = mode;
}

/** Called when a focus phase ends, is stopped early, or the blocker mode is switched off. Must be idempotent. */
export async function stopBlocking(): Promise<void> {
  if (active === "off") return;
  active = "off";
}

export const blockingMode = () => active;
