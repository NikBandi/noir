/**
 * Spellcheck client. Rust side: src-tauri/src/spell.rs (bundled en_US Hunspell dictionary).
 * Results are cached for the session; concurrent lookups of the same word share one request.
 * Outside Tauri (plain `vite` in a browser) every word counts as correct and nothing is suggested.
 */
import { invoke } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "../../lib/settings";

const known = new Map<string, boolean>();
const inflight = new Map<string, Promise<boolean>>();
const suggestCache = new Map<string, string[]>();
/** "Ignore" from the context menu: this session only. */
const ignored = new Set<string>();

/** Cached verdict, or undefined if the word hasn't been checked yet. */
export function cachedCheck(word: string): boolean | undefined {
  if (ignored.has(word)) return true;
  return known.get(word);
}

/** Check many words in one IPC round trip; returns a map word -> correct. */
export async function checkWords(words: Iterable<string>): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const ask: string[] = [];
  const waits: Promise<void>[] = [];
  for (const w of new Set(words)) {
    const c = cachedCheck(w);
    if (c !== undefined) { out.set(w, c); continue; }
    const p = inflight.get(w);
    if (p) waits.push(p.then((v) => { out.set(w, v); }));
    else ask.push(w);
  }
  if (ask.length) {
    const req = invoke<boolean[]>("spell_check", { words: ask }).catch((err) => {
      console.warn("spell_check unavailable", err);
      return ask.map(() => true);
    });
    ask.forEach((w, i) => {
      const p = req.then((r) => {
        const v = r[i] ?? true;
        known.set(w, v);
        inflight.delete(w);
        return v;
      });
      inflight.set(w, p);
      waits.push(p.then((v) => { out.set(w, v); }));
    });
  }
  await Promise.all(waits);
  return out;
}

export async function suggest(word: string): Promise<string[]> {
  const hit = suggestCache.get(word);
  if (hit) return hit;
  const list = await invoke<string[]>("spell_suggest", { word }).catch(() => [] as string[]);
  suggestCache.set(word, list);
  return list;
}

export async function addToDictionary(word: string): Promise<void> {
  known.set(word, true);
  emitSpellChanged();
  await invoke("spell_add_word", { word });
}

export function ignoreWord(word: string): void {
  ignored.add(word);
  emitSpellChanged();
}

// ---- dictionary changes (add / ignore): editors re-check everything -----------------------------------

const changeListeners = new Set<() => void>();
export function onSpellChanged(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => { changeListeners.delete(fn); };
}
function emitSpellChanged() { changeListeners.forEach((fn) => fn()); }

// ---- settings: notes.spellcheck / notes.autocorrect (both default on) ----------------------------------

export interface SpellSettings { spellcheck: boolean; autocorrect: boolean }

let settings: SpellSettings = { spellcheck: true, autocorrect: true };
let loaded: Promise<void> | null = null;
const settingListeners = new Set<(s: SpellSettings) => void>();

export function spellSettings(): SpellSettings { return settings; }

export function loadSpellSettings(): Promise<void> {
  loaded ??= Promise.all([getSetting("notes.spellcheck", true), getSetting("notes.autocorrect", true)])
    .then(([spellcheck, autocorrect]) => {
      settings = { spellcheck: spellcheck !== false, autocorrect: autocorrect !== false };
      settingListeners.forEach((fn) => fn(settings));
    })
    .catch((err) => { console.error(err); });
  return loaded;
}

export function setSpellSetting(key: keyof SpellSettings, value: boolean): void {
  settings = { ...settings, [key]: value };
  settingListeners.forEach((fn) => fn(settings));
  setSetting(`notes.${key}`, value).catch(console.error);
}

export function onSpellSettings(fn: (s: SpellSettings) => void): () => void {
  settingListeners.add(fn);
  return () => { settingListeners.delete(fn); };
}
