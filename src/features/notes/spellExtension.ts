/**
 * Spellcheck underlines + autocorrect-as-you-type for the notes editor, backed by the Rust checker (spell.ts).
 *
 * Spellcheck: changed textblocks are marked dirty (mapped through every transaction). After a short pause
 * the plugin view fetches verdicts for their unknown words in one batch; the state then rebuilds those
 * blocks' decorations synchronously from the cache. The word being typed isn't underlined until the caret
 * leaves it. Code, code blocks and links are never checked.
 *
 * Autocorrect: when a word is finished (space or punctuation) it's replaced if it's a curated typo, or if
 * the checker rejects it and the top suggestion is one edit away (words over 3 letters, not capitalised
 * mid-sentence). The fix is its own undo step and flashes briefly; Ctrl+Z or Backspace straight after
 * undoes it, and that word is then left alone for the rest of the session.
 */
import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { closeHistory, undo } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { editDistance, matchCase, typoFix } from "./autocorrect";
import { cachedCheck, checkWords, onSpellChanged, onSpellSettings, spellSettings, suggest } from "./spell";

export const MISSPELLED_CLASS = "noir-misspelled";
export const CORRECTED_CLASS = "noir-autocorrected";

const CHECK_DELAY = 350;
const FLASH_MS = 1200;
/** Characters that finish a word and trigger autocorrect. */
const TRIGGER = /^[\s.,!?;:)\]}"”]$/u;
const WORD = /\p{L}+(?:['’]\p{L}+)*/gu;
/** Only opening punctuation may sit between whitespace and an autocorrected word ("(teh", "“teh"). */
const SAFE_PREFIX = /^[(["'“‘{*]*$/u;

interface Range { from: number; to: number }
interface Word extends Range { word: string }
interface Correction extends Range { original: string; fixed: string; caret: number }
interface Pending extends Range { word: string; id: number }

interface SpellState {
  decos: DecorationSet;
  flash: DecorationSet;
  dirty: Range[];
  /** Word under the caret, left unchecked while it's being typed. */
  deferred: Range | null;
  last: Correction | null;
  pending: Pending[];
}

type Meta =
  | { type: "refresh" }
  | { type: "checked" }
  | { type: "corrected"; correction: Correction; pendingId?: number }
  | { type: "reverted" }
  | { type: "unflash" }
  | { type: "pending"; pending: Pending }
  | { type: "dropPending"; id: number };

export const spellKey = new PluginKey<SpellState>("noirSpell");

/** Words reverted by the user this session: never autocorrect them again. */
const reverted = new Set<string>();

// ---- scanning -----------------------------------------------------------------------------------------

const isBlanked = (node: PMNode) => node.marks.some((m) => m.type.name === "code" || m.type.name === "link");

/** Checkable words of one textblock whose content starts at `start`. */
function scanBlock(block: PMNode, start: number): Word[] {
  if (block.type.spec.code) return [];
  let text = "";
  block.forEach((child) => {
    if (child.isText) text += isBlanked(child) ? " ".repeat(child.text!.length) : child.text!;
    else text += " ".repeat(child.nodeSize); // hard breaks, images: word boundaries
  });
  const out: Word[] = [];
  for (const chunk of text.matchAll(/\S+/g)) {
    const c = chunk[0];
    // URLs, e-mail addresses, paths, file names, handles, numbers-with-letters.
    if (/:\/\/|^www\.|@|[\\/]|\w\.\w|[_#$%^&=<>|~`]|\d/.test(c)) continue;
    for (const m of c.matchAll(WORD)) {
      const w = m[0];
      if (w.length < 2) continue;
      if (w === w.toUpperCase()) continue;               // acronyms
      if (/\p{Lu}/u.test(w.slice(1))) continue;           // camelCase / identifiers
      const from = start + chunk.index! + m.index!;
      out.push({ from, to: from + w.length, word: w });
    }
  }
  return out;
}

/** Textblocks touching any of the ranges, each once. */
function blocksIn(doc: PMNode, ranges: Range[]): { node: PMNode; pos: number }[] {
  const seen = new Map<number, PMNode>();
  for (const r of ranges) {
    const from = Math.max(0, Math.min(r.from, doc.content.size) - 1);
    const to = Math.min(doc.content.size, Math.max(r.to, r.from) + 1);
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) { seen.set(pos, node); return false; }
      return true;
    });
  }
  return [...seen].map(([pos, node]) => ({ pos, node }));
}

const wholeDoc = (doc: PMNode): Range[] => [{ from: 0, to: doc.content.size }];

/**
 * Rebuild underlines for the dirty blocks from the cache. Words not cached yet keep their block dirty.
 * The word the caret sits at the end of stays unmarked while it's being typed (`typing`, or still deferred).
 */
function recheck(st: SpellState, doc: PMNode, head: number, typing: boolean): SpellState {
  if (!spellSettings().spellcheck) return { ...st, decos: DecorationSet.empty, dirty: [], deferred: null };
  let decos = st.decos;
  const dirty: Range[] = [];
  let deferred: Range | null = null;
  for (const { node, pos } of blocksIn(doc, st.dirty)) {
    const start = pos + 1, end = pos + node.nodeSize - 1;
    const words = scanBlock(node, start);
    const add: Decoration[] = [];
    let incomplete = false;
    for (const w of words) {
      if (head === w.to && (typing || (st.deferred?.from === w.from))) { deferred = { from: w.from, to: w.to }; continue; }
      const ok = cachedCheck(w.word);
      if (ok === undefined) { incomplete = true; continue; }
      if (!ok) add.push(Decoration.inline(w.from, w.to, { class: MISSPELLED_CLASS }, { word: w.word }));
    }
    decos = decos.remove(decos.find(start, end)).add(doc, add);
    if (incomplete) dirty.push({ from: start, to: end });
  }
  return { ...st, decos, dirty, deferred };
}

function changedRanges(tr: Transaction): Range[] {
  const out: Range[] = [];
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((_os, _oe, ns, ne) => out.push({ from: rest.map(ns, -1), to: rest.map(ne, 1) }));
  });
  return out;
}

// ---- plugin state -------------------------------------------------------------------------------------

function init(state: EditorState): SpellState {
  return { decos: DecorationSet.empty, flash: DecorationSet.empty, dirty: wholeDoc(state.doc), deferred: null, last: null, pending: [] };
}

function apply(tr: Transaction, prev: SpellState, _old: EditorState, next: EditorState): SpellState {
  const meta = tr.getMeta(spellKey) as Meta | undefined;
  let st: SpellState = prev;
  const head = tr.selection.head;

  if (tr.docChanged) {
    const changed = changedRanges(tr);
    let decos = prev.decos.map(tr.mapping, tr.doc);
    // Stale underlines inside an edit would stretch over the new text: drop them now, re-add on recheck.
    for (const r of changed) decos = decos.remove(decos.find(Math.max(0, r.from - 1), r.to + 1));
    const mapR = (r: Range): Range => ({ from: tr.mapping.map(r.from, -1), to: tr.mapping.map(r.to, 1) });
    st = {
      decos,
      flash: prev.flash.map(tr.mapping, tr.doc),
      dirty: [...prev.dirty.map(mapR), ...changed],
      deferred: prev.deferred && mapR(prev.deferred),
      last: meta?.type === "corrected" ? prev.last : null,
      pending: prev.pending
        .map((p) => ({ ...p, from: tr.mapping.map(p.from, 1), to: tr.mapping.map(p.to, -1) }))
        .filter((p) => p.to - p.from === p.word.length),
    };
  }

  // The caret left the word that was being typed: check it now.
  if (st.deferred && (head < st.deferred.from || head > st.deferred.to)) {
    st = { ...st, dirty: [...st.dirty, st.deferred], deferred: null };
  }

  switch (meta?.type) {
    case "refresh":
      st = { ...st, decos: DecorationSet.empty, dirty: wholeDoc(next.doc) };
      break;
    case "corrected": {
      const c = meta.correction;
      st = {
        ...st,
        last: c,
        flash: DecorationSet.create(next.doc, [Decoration.inline(c.from, c.to, { class: CORRECTED_CLASS })]),
        pending: meta.pendingId === undefined ? st.pending : st.pending.filter((p) => p.id !== meta.pendingId),
      };
      break;
    }
    case "reverted":
      st = { ...st, last: null, flash: DecorationSet.empty };
      break;
    case "unflash":
      st = { ...st, flash: DecorationSet.empty };
      break;
    case "pending":
      st = { ...st, pending: [...st.pending, meta.pending] };
      break;
    case "dropPending":
      st = { ...st, pending: st.pending.filter((p) => p.id !== meta.id) };
      break;
  }

  // Only cached verdicts are used here, so this is cheap; uncached blocks stay dirty for the view to fetch.
  if (st.dirty.length && (tr.docChanged || meta?.type === "checked" || meta?.type === "refresh")) {
    st = recheck(st, next.doc, head, tr.docChanged);
  }
  return st;
}

// ---- autocorrect --------------------------------------------------------------------------------------

let pendingSeq = 0;

/** Replace [from, to) (which must still read `original`) with `fixed`, flash it, remember it for revert. */
function correct(view: EditorView, from: number, to: number, original: string, fixed: string, pendingId?: number): boolean {
  const { state } = view;
  if (to > state.doc.content.size || state.doc.textBetween(from, to) !== original) return false;
  const tr = state.tr.insertText(fixed, from, to);
  const end = from + fixed.length;
  // Backspace reverts only while the caret sits just past the trigger character; if the user has typed on
  // (a slow dictionary lookup), Backspace keeps its normal meaning and only Ctrl+Z reverts.
  const caret = tr.selection.empty && tr.selection.head === end + 1 ? end + 1 : -1;
  tr.setMeta(spellKey, { type: "corrected", pendingId, correction: { from, to: end, original, fixed, caret } } satisfies Meta);
  // Its own history event: closed before (not merged with the typing) and after (not merged with what follows).
  view.dispatch(closeHistory(tr));
  view.dispatch(closeHistory(view.state.tr));
  return true;
}

/** Undo the correction that was just made, if nothing has been typed since. */
function revert(view: EditorView, viaBackspace: boolean): boolean {
  const st = spellKey.getState(view.state);
  const c = st?.last;
  if (!c) return false;
  const sel = view.state.selection;
  if (viaBackspace && (!sel.empty || sel.head !== c.caret)) return false;
  if (view.state.doc.textBetween(c.from, c.to) !== c.fixed) return false;
  // Undo the correction's history event rather than typing the original back in as a new edit
  // (which a further Ctrl+Z would undo into the correction again).
  const ok = undo(view.state, (tr) => view.dispatch(tr.setMeta(spellKey, { type: "reverted" } satisfies Meta)));
  if (ok) reverted.add(c.original.toLowerCase());
  return ok;
}

/** Finished word right before `pos` (in the same textblock), if it's eligible for autocorrect. */
function finishedWord(state: EditorState, pos: number): (Word & { sentenceStart: boolean }) | null {
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  if ($pos.marks().some((m) => m.type.name === "code" || m.type.name === "link")) return null;
  const before = parent.textBetween(0, $pos.parentOffset, undefined, "￼");
  const m = /(\S*?)(\p{L}+(?:['’]\p{L}+)*)$/u.exec(before);
  if (!m) return null;
  const [, prefix, word] = m;
  if (!SAFE_PREFIX.test(prefix)) return null;
  const from = pos - word.length;
  const { code, link } = state.schema.marks;
  if ((code && state.doc.rangeHasMark(from, pos, code)) || (link && state.doc.rangeHasMark(from, pos, link))) return null;
  const lead = before.slice(0, before.length - word.length - prefix.length).trimEnd();
  return { from, to: pos, word, sentenceStart: lead === "" || /[.!?:]["”')\]]*$/u.test(lead) };
}

function autocorrect(view: EditorView, from: number, to: number, text: string): void {
  if (!spellSettings().autocorrect || from !== to || !TRIGGER.test(text)) return;
  const w = finishedWord(view.state, from);
  if (!w || reverted.has(w.word.toLowerCase())) return;
  if (text === "." && w.word.length === 1) return; // "i.e.", "e.g.": abbreviations, not the pronoun

  const fix = typoFix(w.word);
  if (fix) {
    // Let ProseMirror insert the typed character first, then fix the word as its own step.
    queueMicrotask(() => { correct(view, w.from, w.to, w.word, fix); });
    return;
  }

  // Dictionary path: conservative.
  const word = w.word;
  if (word.length <= 3 || word === word.toUpperCase()) return;
  if (!w.sentenceStart && word[0] !== word[0].toLowerCase()) return; // probably a name
  if (cachedCheck(word) === true) return;
  const id = ++pendingSeq;
  queueMicrotask(() => {
    if (view.isDestroyed) return;
    view.dispatch(view.state.tr.setMeta(spellKey, { type: "pending", pending: { from: w.from, to: w.to, word, id } } satisfies Meta));
    (async () => {
      const ok = (await checkWords([word])).get(word);
      const top = ok === false ? (await suggest(word))[0] : undefined;
      if (view.isDestroyed) return;
      const p = spellKey.getState(view.state)?.pending.find((x) => x.id === id);
      const fixed = top && editDistance(word.toLowerCase(), top.toLowerCase(), 1) === 1 ? matchCase(word, top) : null;
      if (p && fixed && fixed !== word && spellSettings().autocorrect && !reverted.has(word.toLowerCase())) {
        if (correct(view, p.from, p.to, word, fixed, id)) return;
      }
      if (p) view.dispatch(view.state.tr.setMeta(spellKey, { type: "dropPending", id } satisfies Meta));
    })().catch(console.error);
  });
}

// ---- the extension ------------------------------------------------------------------------------------

function spellView(view: EditorView) {
  let timer: number | undefined;
  let flashTimer: number | undefined;
  let running = false;

  const dispatch = (meta: Meta) => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(spellKey, meta)); };

  const run = async () => {
    timer = undefined;
    const st = spellKey.getState(view.state);
    if (!st?.dirty.length || !spellSettings().spellcheck || running) return;
    running = true;
    try {
      const words = blocksIn(view.state.doc, st.dirty).flatMap(({ node, pos }) => scanBlock(node, pos + 1).map((w) => w.word));
      await checkWords(words.filter((w) => cachedCheck(w) === undefined));
    } finally {
      running = false;
    }
    dispatch({ type: "checked" });
  };

  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { run().catch(console.error); }, CHECK_DELAY);
  };

  const offSettings = onSpellSettings(() => dispatch({ type: "refresh" }));
  const offDict = onSpellChanged(() => dispatch({ type: "refresh" }));
  schedule();

  return {
    update(v: EditorView, prevState: EditorState) {
      const st = spellKey.getState(v.state);
      const prev = spellKey.getState(prevState);
      if (!st) return;
      if (st.dirty.length && (v.state.doc !== prevState.doc || st.dirty !== prev?.dirty)) schedule();
      if (st.last && st.last !== prev?.last) {
        window.clearTimeout(flashTimer);
        flashTimer = window.setTimeout(() => dispatch({ type: "unflash" }), FLASH_MS);
      }
    },
    destroy() {
      window.clearTimeout(timer);
      window.clearTimeout(flashTimer);
      offSettings();
      offDict();
    },
  };
}

export const Spellcheck = Extension.create({
  name: "noirSpellcheck",
  // Above StarterKit's history keymap so Ctrl+Z can revert an autocorrection first.
  priority: 1100,

  addProseMirrorPlugins() {
    return [
      new Plugin<SpellState>({
        key: spellKey,
        state: { init: (_config, state) => init(state), apply },
        view: spellView,
        props: {
          decorations: (state) => {
            const st = spellKey.getState(state);
            if (!st) return null;
            const flash = st.flash.find();
            return flash.length ? st.decos.add(state.doc, flash) : st.decos;
          },
          handleTextInput: (view, from, to, text) => {
            autocorrect(view, from, to, text);
            return false;
          },
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      "Mod-z": () => revert(this.editor.view, false),
      Backspace: () => revert(this.editor.view, true),
    };
  },
});

/** The misspelled word at a document position, if any (for the context menu). */
export function misspelledAt(editor: Editor, pos: number): Word | null {
  const st = spellKey.getState(editor.state);
  const hit = st?.decos.find(pos, pos).find((d) => d.from <= pos && pos <= d.to);
  if (!hit) return null;
  return { from: hit.from, to: hit.to, word: editor.state.doc.textBetween(hit.from, hit.to) };
}

/** Replace a misspelled word from the context menu. */
export function replaceWord(editor: Editor, w: Word, replacement: string): void {
  if (editor.state.doc.textBetween(w.from, w.to) !== w.word) return;
  editor.chain().focus().command(({ tr }) => { tr.insertText(replacement, w.from, w.to); return true; }).run();
}
