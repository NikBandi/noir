/**
 * Frontend ↔ Rust contract. Rust side: src-tauri/src/alarms.rs.
 * Sound sources are either "builtin:<name>" (synthesized in Rust: noir | soft | pulse)
 * or an absolute file path (custom sounds, copied into the app data dir by soundImport).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface AlarmDto {
  id: string;
  time: string;          // "HH:MM" 24h local
  label: string;
  repeatDays: number[];  // 0=Sun..6=Sat; empty = one-off
  date: string | null;   // "YYYY-MM-DD" for one-off alarms, null for repeating
  sound: string;
  snoozeMin: number;
  enabled: boolean;
}

export const BUILTIN_SOUNDS = [
  { source: "builtin:noir", name: "Noir" },
  { source: "builtin:soft", name: "Soft" },
  { source: "builtin:pulse", name: "Pulse" },
] as const;

export const alarmsSync = (alarms: AlarmDto[]) => invoke<void>("alarms_sync", { alarms });
export const alarmSnooze = (id: string, minutes: number) => invoke<void>("alarm_snooze", { id, minutes });
export const alarmDismiss = (id: string) => invoke<void>("alarm_dismiss", { id });
export const soundPlay = (source: string, looped = false) => invoke<void>("sound_play", { source, looped });
export const soundStop = () => invoke<void>("sound_stop");
export const soundImport = (srcPath: string) =>
  invoke<{ name: string; filePath: string }>("sound_import", { srcPath });

/** Fired by Rust when an alarm (or a snoozed alarm) goes off. Rust also shows the window and loops the sound. */
export const onAlarmFired = (cb: (a: AlarmDto) => void): Promise<UnlistenFn> =>
  listen<AlarmDto>("alarm-fired", (e) => cb(e.payload));
