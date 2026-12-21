/**
 * Site & app blocker for focus sessions (SPEC §6). Rust side: src-tauri/src/blocker.rs (+ the elevated
 * `noir-blocker` helper for the hosts file). The blocklist lives in the `blocklist` table: type "site" | "app".
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { db, newId, now } from "../../lib/db";
import type { BlockerMode } from "./FocusContext";

export type BlockKind = "site" | "app";
export interface BlockItem { id: string; type: BlockKind; value: string; grp: string }

export interface BlockerStatus {
  helperInstalled: boolean;
  helperBundled: boolean;
  sitesActive: string[];
  appsActive: string[];
  rejected: string[];
  warning: string | null;
  /** Persistent hosts-file / helper problem (e.g. damaged markers). */
  error: string | null;
  /** False on standard Windows accounts: the helper can't be installed. */
  adminCapable: boolean;
}

/** Safety net if Noir dies mid-session: the helper drops expired blocks on its next run (or at logon). */
const DEFAULT_EXPIRY_MS = 3 * 60 * 60 * 1000;

export const blockerStatus = () => invoke<BlockerStatus>("blocker_status");
export const blockerInstallHelper = () => invoke<BlockerStatus>("blocker_install_helper");
export const listRunningApps = () => invoke<string[]>("list_running_apps");
const blockerStart = (domains: string[], apps: string[], until: number) => invoke<BlockerStatus>("blocker_start", { domains, apps, until });
const blockerStop = () => invoke<BlockerStatus>("blocker_stop");

// ---- blocklist persistence ----

export async function loadBlocklist(): Promise<BlockItem[]> {
  return (await db()).select<BlockItem[]>(
    "SELECT id, type, value, grp FROM blocklist WHERE deleted_at IS NULL ORDER BY type, value",
  );
}

export async function addBlockItems(type: BlockKind, values: string[], grp = ""): Promise<void> {
  if (state.mode === "strict") throw new Error("The blocklist is locked during a strict session.");
  const existing = new Set((await loadBlocklist()).filter((i) => i.type === type).map((i) => i.value));
  const d = await db();
  const t = now();
  for (const v of values) {
    if (existing.has(v)) continue;
    existing.add(v);
    await d.execute("INSERT INTO blocklist (id, type, value, grp, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)", [newId(), type, v, grp, t]);
  }
  await refreshBlocking();
}

export async function removeBlockItem(id: string): Promise<void> {
  if (state.mode === "strict") throw new Error("The blocklist is locked during a strict session.");
  const t = now();
  await (await db()).execute("UPDATE blocklist SET deleted_at = $1, updated_at = $1 WHERE id = $2", [t, id]);
  await refreshBlocking();
}

/** Same grammar the Rust side enforces (it re-validates everything; this is just for instant feedback). */
export function normalizeSite(raw: string): string | null {
  let d = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].replace(/\.$/, "");
  if (d.startsWith("www.")) d = d.slice(4);
  if (!d || d.length > 249 || !/^[a-z0-9.-]+$/.test(d)) return null;
  const labels = d.split(".");
  if (labels.length < 2 || labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return d;
}

export function normalizeApp(raw: string): string | null {
  const base = raw.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  const name = base.endsWith(".exe") ? base : `${base}.exe`;
  return name.length > 4 && name.length <= 64 && /^[a-z0-9 ._\-+()]+\.exe$/.test(name) ? name : null;
}

// ---- session state (tiny store so Settings / Focus can show what's active) ----

interface BlockerState {
  mode: BlockerMode; until: number | null; status: BlockerStatus | null;
  /** Latest problem to show (failed call, helper warning or hosts error); null when all is well. */
  problem: string | null;
}
let state: BlockerState = { mode: "off", until: null, status: null, problem: null };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const problemOf = (s: BlockerStatus) => s.warning ?? s.error ?? null;
/** Record a status from Rust (and its warning/error) in the store. */
const setStatus = (s: BlockerStatus) => set({ status: s, problem: problemOf(s) });
/** Run a blocker call; failures are stored as `problem` and rethrown. */
async function tracked<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e) { set({ problem: errText(e) }); throw e; }
}
const listeners = new Set<() => void>();
const set = (patch: Partial<BlockerState>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useBlockerState = () => useSyncExternalStore(subscribe, () => state);
export const blockingMode = () => state.mode;

async function apply(until: number): Promise<BlockerStatus> {
  const items = await loadBlocklist();
  const status = await blockerStart(
    items.filter((i) => i.type === "site").map((i) => i.value),
    items.filter((i) => i.type === "app").map((i) => i.value),
    until,
  );
  if (status.warning) console.warn("[blocker]", status.warning);
  return status;
}

/**
 * Start, stop and refresh run strictly one after another. Without this a quick Start → Stop could reach the
 * helper as stop-then-start (start awaits a DB read first), leaving blocking on while the UI shows idle.
 */
let chain: Promise<unknown> = Promise.resolve();
const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
};

/** Called when a focus phase starts (or resumes after a restart) with a mode other than "off". */
export function startBlocking(mode: BlockerMode, until?: number | null): Promise<void> {
  return serial(() => startBlockingNow(mode, until));
}
async function startBlockingNow(mode: BlockerMode, until?: number | null): Promise<void> {
  if (mode === "off") return stopBlockingNow();
  const u = until && until > Date.now() ? until : Date.now() + DEFAULT_EXPIRY_MS;
  set({ mode, until: u });
  setStatus(await tracked(apply(u)));
}

/** Called when a focus phase ends, is stopped early, or the mode is switched off. Idempotent. */
export function stopBlocking(): Promise<void> {
  return serial(stopBlockingNow);
}
async function stopBlockingNow(): Promise<void> {
  if (state.mode === "off") return;
  // Only leave "blocking" mode once the stop actually succeeded; on failure the UI keeps showing the session
  // as blocking, with the error in `problem`.
  const s = await tracked(blockerStop());
  set({ mode: "off", until: null });
  setStatus(s);
}

/** Re-apply the current blocklist to a running (non-strict-locked) session after edits. */
export function refreshBlocking(): Promise<void> {
  return serial(async () => {
    if (state.mode === "off" || !state.until) return;
    setStatus(await tracked(apply(state.until)));
  });
}

/** Launch-time crash safety: clear any leftover blocks when no session is being resumed. */
export async function cleanupBlocking(): Promise<void> {
  if (state.mode !== "off") return;
  setStatus(await tracked(blockerStop()));
}

export async function refreshBlockerStatus(): Promise<BlockerStatus> {
  const s = await tracked(blockerStatus());
  setStatus(s);
  return s;
}

/** Settings "Test": round-trip a harmless domain through the helper, then clear it. Not during sessions. */
export function testSiteBlocking(): Promise<{ ok: boolean; warning: string | null }> {
  // Serialized so a session started meanwhile can't have its blocks wiped by the test's stop.
  return serial(async () => {
    if (state.mode !== "off") throw new Error("Stop the focus session to run the test.");
    const started = await blockerStart(["example.com"], [], Date.now() + 60_000);
    const stopped = await blockerStop();
    setStatus(stopped);
    return {
      ok: started.sitesActive.includes("example.com") && !stopped.sitesActive.includes("example.com"),
      warning: started.warning ?? stopped.warning ?? started.error ?? stopped.error,
    };
  });
}
