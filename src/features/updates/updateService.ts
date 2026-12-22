import { useSyncExternalStore } from "react";
import { backupBeforeUpdate } from "../../lib/backup";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getSetting, setSetting } from "../../lib/settings";

export const AUTO_CHECK_KEY = "updates.autoCheck";
export const LAST_CHECKED_KEY = "updates.lastChecked";
const STARTUP_DELAY_MS = 10_000;
const INTERVAL_MS = 6 * 60 * 60 * 1000;

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "available"; version: string; notes: string; /** The last download attempt failed. */ error?: string }
  | { kind: "downloading"; version: string; percent: number | null }
  | { kind: "installing"; version: string }
  | { kind: "error"; message: string };

type State = { status: UpdateStatus; lastChecked: number | null; dismissed: string | null };

let state: State = { status: { kind: "idle" }, lastChecked: null, dismissed: null };
let pending: Update | null = null;
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useUpdateState(): State {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}

function describe(err: unknown): string {
  const msg = String((err as { message?: string })?.message ?? err);
  if (/404|not found|could not fetch a valid release json/i.test(msg)) return "No published release found yet.";
  if (/network|connect|dns|timed? ?out|offline|error sending request/i.test(msg)) return "Couldn't reach the update server. Check your connection.";
  return msg;
}

/** Check for an update. Background checks swallow errors (offline, no release yet); manual checks surface them. */
export async function checkForUpdates({ manual }: { manual: boolean }): Promise<void> {
  const busy = state.status.kind;
  if (busy === "checking" || busy === "downloading" || busy === "installing") return;
  const prev = state.status;
  set({ status: { kind: "checking" } });
  try {
    const update = await check();
    const now = Date.now();
    set({ lastChecked: now });
    void setSetting(LAST_CHECKED_KEY, now).catch(() => {});
    if (update) {
      pending = update;
      set({ status: { kind: "available", version: update.version, notes: update.body ?? "" } });
      if (manual) set({ dismissed: null });
    } else {
      pending = null;
      set({ status: manual ? { kind: "upToDate" } : { kind: "idle" } });
    }
  } catch (err) {
    // A failed background check (offline, server hiccup) must not hide an update found earlier: restore what was shown.
    set({ status: manual ? { kind: "error", message: describe(err) } : prev });
  }
}

export async function downloadAndInstall(): Promise<void> {
  const update = pending;
  // One download at a time: a double click, or the banner and Settings both clicked, must not start two.
  if (!update || state.status.kind === "downloading" || state.status.kind === "installing") return;
  const version = update.version;
  let total = 0;
  let done = 0;
  set({ status: { kind: "downloading", version, percent: null } });
  try {
    await backupBeforeUpdate(); // a bad update can always be undone from Settings > Backups; never throws
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        done += ev.data.chunkLength;
        set({ status: { kind: "downloading", version, percent: total ? Math.min(100, Math.round((done / total) * 100)) : null } });
      } else if (ev.event === "Finished") set({ status: { kind: "installing", version } });
    });
    await relaunch();
  } catch (err) {
    // Back to "available" so Update & restart is offered again (banner and Settings), with the error alongside.
    console.error(err);
    set({ status: { kind: "available", version, notes: update.body ?? "", error: `Update failed: ${describe(err)}` } });
  }
}

export function dismissUpdate() {
  if (state.status.kind === "available") set({ dismissed: state.status.version });
}

let started = false;
/** Starts the background checker once: ~10s after launch, then every 6 hours (when auto-check is on). */
export function startUpdateScheduler(): () => void {
  if (started) return () => {};
  started = true;
  void getSetting<number | null>(LAST_CHECKED_KEY, null).then((v) => { if (v && !state.lastChecked) set({ lastChecked: v }); }).catch(() => {});
  const run = async () => {
    const auto = await getSetting<boolean>(AUTO_CHECK_KEY, true).catch(() => true);
    if (auto) await checkForUpdates({ manual: false });
  };
  const t = window.setTimeout(run, STARTUP_DELAY_MS);
  const i = window.setInterval(run, INTERVAL_MS);
  return () => { window.clearTimeout(t); window.clearInterval(i); started = false; };
}
