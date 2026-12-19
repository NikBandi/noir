/**
 * Obsidian-style folding. List items (bullet, ordered, task) with nested lists and top-level headings
 * (their section up to the next heading of the same or higher level) get a gutter chevron. The
 * folded state is a `collapsed` node attribute, so it is saved with the note's JSON.
 *
 * Folding is view state, not an edit: fold transactions stay out of undo history and carry FOLD_META,
 * so the save path can store them without bumping the note's edited time.
 */
import { Extension } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { motionAllowed } from "../../components/caret";
import s from "./editor.module.css";

const ITEM_TYPES = new Set(["listItem", "taskItem"]);
const FOLDABLE_TYPES = new Set([...ITEM_TYPES, "heading"]);
const FOLD_MS = 180;

/** Transaction meta set on every fold/unfold (only `collapsed` attributes change). */
export const FOLD_META = "noirFold";

/** True when every doc-changing transaction of an update only toggled folds. */
export function isFoldOnly(trs: readonly Transaction[]): boolean {
  const changed = trs.filter((t) => t.docChanged);
  return changed.length > 0 && changed.every((t) => t.getMeta(FOLD_META) === true);
}

interface Fold {
  /** Position of the foldable node. */
  pos: number;
  node: PMNode;
  collapsed: boolean;
  /** Positions of the nodes that hide when folded. */
  targets: number[];
  /** Range covered by those nodes. */
  from: number;
  to: number;
}

function computeFolds(doc: PMNode): Fold[] {
  const folds: Fold[] = [];
  const push = (pos: number, node: PMNode, targets: number[], to: number) => {
    if (targets.length) folds.push({ pos, node, collapsed: node.attrs.collapsed === true, targets, from: targets[0], to });
  };
  // Headings: siblings at the top level until the next heading of the same or higher level.
  const top: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, pos) => top.push({ pos, node }));
  top.forEach(({ pos, node }, i) => {
    if (node.type.name !== "heading") return;
    const level = node.attrs.level as number;
    const targets: number[] = [];
    let end = pos + node.nodeSize;
    for (let j = i + 1; j < top.length; j++) {
      const n = top[j].node;
      if (n.type.name === "heading" && (n.attrs.level as number) <= level) break;
      targets.push(top[j].pos);
      end = top[j].pos + n.nodeSize;
    }
    push(pos, node, targets, end);
  });
  // List items: their nested lists.
  doc.descendants((node, pos) => {
    if (node.isTextblock) return false;
    if (!ITEM_TYPES.has(node.type.name)) return true;
    const targets: number[] = [];
    let end = pos;
    node.forEach((child, off) => {
      if (child.type.spec.group?.includes("list") || /List$/.test(child.type.name)) {
        targets.push(pos + 1 + off);
        end = pos + 1 + off + child.nodeSize;
      }
    });
    push(pos, node, targets, end);
    return true;
  });
  return folds;
}

/** Docs are immutable, so folds are computed once per doc. */
const foldCache = new WeakMap<PMNode, Fold[]>();
function findFolds(doc: PMNode): Fold[] {
  let f = foldCache.get(doc);
  if (!f) { f = computeFolds(doc); foldCache.set(doc, f); }
  return f;
}

const CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

function chevron(collapsed: boolean) {
  return (view: EditorView, getPos: () => number | undefined) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = s.foldToggle;
    btn.contentEditable = "false";
    btn.tabIndex = -1;
    btn.setAttribute("aria-label", collapsed ? "Expand" : "Collapse");
    btn.setAttribute("aria-expanded", String(!collapsed));
    btn.innerHTML = CHEVRON;
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const p = getPos();
      if (p !== undefined) toggleFold(view, p - 1);
    });
    return btn;
  };
}

function decorate(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  for (const f of findFolds(doc)) {
    decos.push(Decoration.widget(f.pos + 1, chevron(f.collapsed), {
      side: -1, ignoreSelection: true, key: `fold-${f.collapsed ? 1 : 0}`,
    }));
    if (!f.collapsed) continue;
    decos.push(Decoration.node(f.pos, f.pos + f.node.nodeSize, { class: s.foldCollapsed }));
    for (const t of f.targets) {
      const n = doc.nodeAt(t);
      if (n) decos.push(Decoration.node(t, t + n.nodeSize, { class: s.foldHidden }));
    }
  }
  return DecorationSet.create(doc, decos);
}

interface FoldState {
  decos: DecorationSet;
  /** Positions of folds whose collapse animation is running, mapped through every transaction (-1 = gone). */
  tracked: ReadonlyMap<number, number>;
}
type TrackMeta = { track: number; pos: number } | { untrack: number };

const key = new PluginKey<FoldState>("noirFolding");
let trackSeq = 0;

/** A transaction that only flips fold state: kept out of undo history and marked for the save path. */
function foldTr(state: EditorState): Transaction {
  return state.tr.setMeta("addToHistory", false).setMeta(FOLD_META, true);
}

function setCollapsed(tr: Transaction, pos: number, collapsed: boolean) {
  const node = tr.doc.nodeAt(pos);
  if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed });
  return tr;
}

/** The DOM elements of a fold's targets (for the height animation). */
function targetEls(view: EditorView, f: Fold): HTMLElement[] {
  return f.targets.map((t) => view.nodeDOM(t)).filter((n): n is HTMLElement => n instanceof HTMLElement);
}

/** Fold or unfold the foldable node at `pos`, animating height. */
export function toggleFold(view: EditorView, pos: number) {
  const f = findFolds(view.state.doc).find((x) => x.pos === pos);
  if (!f) return false;
  const animate = motionAllowed();
  if (!f.collapsed) {
    const els = animate ? targetEls(view, f) : [];
    const id = ++trackSeq;
    const commit = () => {
      els.forEach((el) => { el.style.overflow = ""; el.getAnimations().forEach((a) => a.cancel()); });
      if (view.isDestroyed) return;
      // The doc may have changed during the animation: use the fold's mapped position.
      const at = els.length ? key.getState(view.state)?.tracked.get(id) ?? -1 : f.pos;
      const g = findFolds(view.state.doc).find((x) => x.pos === at);
      const tr = foldTr(view.state);
      if (els.length) tr.setMeta(key, { untrack: id } satisfies TrackMeta);
      if (g && !g.collapsed) {
        setCollapsed(tr, g.pos, true);
        // Keep the caret out of the now-hidden range.
        const sel = tr.selection;
        if (sel.from > g.from && sel.from < g.to) tr.setSelection(TextSelection.near(tr.doc.resolve(g.from), -1));
      }
      view.dispatch(tr);
    };
    if (!els.length) { commit(); return true; }
    view.dispatch(view.state.tr.setMeta(key, { track: id, pos: f.pos } satisfies TrackMeta));
    let left = els.length;
    for (const el of els) {
      const h = el.offsetHeight;
      el.style.overflow = "hidden";
      el.animate(
        [{ height: `${h}px`, opacity: 1 }, { height: "0px", opacity: 0, marginTop: "0px", marginBottom: "0px" }],
        { duration: FOLD_MS, easing: "cubic-bezier(0.3, 0, 0.2, 1)", fill: "forwards" },
      ).finished.catch(() => undefined).then(() => {
        if (--left === 0) commit();
      });
    }
    return true;
  }
  view.dispatch(setCollapsed(foldTr(view.state), f.pos, false));
  if (animate) {
    const g = findFolds(view.state.doc).find((x) => x.pos === pos);
    if (g) for (const el of targetEls(view, g)) {
      const h = el.offsetHeight;
      el.style.overflow = "hidden";
      el.animate(
        [{ height: "0px", opacity: 0 }, { height: `${h}px`, opacity: 1 }],
        { duration: FOLD_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      ).finished.finally(() => { el.style.overflow = ""; }).catch(() => {});
    }
  }
  return true;
}

/** The innermost foldable node around the cursor (list item with children, else its section heading). */
function foldAtCursor(state: EditorState): number | null {
  const folds = findFolds(state.doc);
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const p = $from.before(d);
    if (folds.some((f) => f.pos === p)) return p;
  }
  // Inside a heading's section: fold that heading.
  const topPos = $from.depth > 0 ? $from.before(1) : $from.pos;
  let best: Fold | null = null;
  for (const f of folds) {
    if (f.node.type.name !== "heading") continue;
    if (f.pos === topPos || (topPos >= f.from && topPos < f.to)) {
      if (!best || f.pos > best.pos) best = f;
    }
  }
  return best ? best.pos : null;
}

/** Collapsed folds containing `pos` in their hidden range. */
const hiddenAround = (doc: PMNode, pos: number) => findFolds(doc).filter((f) => f.collapsed && pos > f.from && pos < f.to);

/** The end of the last visible line: the doc end, unless that sits inside folded content. */
export function visibleEnd(state: EditorState): number {
  const { doc } = state;
  let pos = TextSelection.atEnd(doc).head;
  for (let guard = 0; guard < 64; guard++) {
    const hit = hiddenAround(doc, pos);
    if (!hit.length) break;
    const outer = hit.reduce((a, b) => (b.from < a.from ? b : a));
    pos = TextSelection.near(doc.resolve(outer.from), -1).head;
  }
  return pos;
}

/**
 * Enter at the end of a collapsed fold's visible line: a new sibling goes after the whole fold (a list
 * item after the item, a paragraph after the heading's section) instead of splitting the hidden children off.
 */
function enterAfterFold(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection;
  if (!sel.empty) return false;
  const { $from } = sel;
  if (!$from.parent.isTextblock || $from.parentOffset !== $from.parent.content.size) return false;
  const folds = findFolds(state.doc);
  let insertAt = -1;
  let fresh: PMNode | null = null;
  if ($from.parent.type.name === "heading" && $from.depth === 1) {
    const f = folds.find((x) => x.pos === $from.before(1));
    if (!f?.collapsed) return false;
    insertAt = f.to;
    fresh = state.schema.nodes.paragraph.createAndFill();
  } else if ($from.depth >= 2 && $from.index($from.depth - 1) === 0) {
    const itemPos = $from.before($from.depth - 1);
    const f = folds.find((x) => x.pos === itemPos);
    if (!f?.collapsed) return false;
    insertAt = itemPos + f.node.nodeSize;
    fresh = f.node.type.createAndFill();
  }
  if (insertAt < 0 || !fresh) return false;
  const tr = state.tr.insert(insertAt, fresh);
  tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1), 1)).scrollIntoView();
  view.dispatch(tr);
  return true;
}

export const Folding = Extension.create({
  name: "noirFolding",
  // Above the list keymaps so Enter on a folded item is handled here first.
  priority: 1000,

  addGlobalAttributes() {
    return [{
      types: ["listItem", "taskItem", "heading"],
      attributes: {
        collapsed: {
          default: false,
          keepOnSplit: false,
          parseHTML: (el: HTMLElement) => el.getAttribute("data-collapsed") === "true",
          renderHTML: (attrs: Record<string, unknown>) => (attrs.collapsed ? { "data-collapsed": "true" } : {}),
        },
      },
    }];
  },

  addKeyboardShortcuts() {
    const run = () => {
      const pos = foldAtCursor(this.editor.state);
      return pos === null ? false : toggleFold(this.editor.view, pos);
    };
    return { "Mod-.": run, "Mod-Shift-[": run, "Mod-{": run, "Mod-Shift-{": run, Enter: () => enterAfterFold(this.editor.view) };
  },

  addProseMirrorPlugins() {
    return [new Plugin<FoldState>({
      key,
      state: {
        init: (_, state) => ({ decos: decorate(state.doc), tracked: new Map() }),
        apply: (tr, old) => {
          let tracked = old.tracked;
          if (tr.docChanged && tracked.size) {
            tracked = new Map([...tracked].map(([id, p]): [number, number] => {
              if (p < 0) return [id, p];
              const r = tr.mapping.mapResult(p, 1);
              return [id, r.deletedAfter ? -1 : r.pos];
            }));
          }
          const meta = tr.getMeta(key) as TrackMeta | undefined;
          if (meta) {
            const next = new Map(tracked);
            if ("track" in meta) next.set(meta.track, meta.pos); else next.delete(meta.untrack);
            tracked = next;
          }
          return { decos: tr.docChanged ? decorate(tr.doc) : old.decos, tracked };
        },
      },
      props: { decorations: (state) => key.getState(state)?.decos },
      appendTransaction: (trs, _old, state) => {
        const docChanged = trs.some((t) => t.docChanged);
        if (!docChanged && !trs.some((t) => t.selectionSet)) return null;
        // If the caret ends up inside folded content (arrow keys, search, undo), unfold around it.
        const unfold = hiddenAround(state.doc, state.selection.head).map((f) => f.pos);
        // A node that lost its children can't stay folded (its next children would appear hidden).
        const stale: number[] = [];
        if (docChanged) {
          const foldable = new Set(findFolds(state.doc).map((f) => f.pos));
          state.doc.descendants((node, pos) => {
            if (FOLDABLE_TYPES.has(node.type.name) && node.attrs.collapsed === true && !foldable.has(pos)) stale.push(pos);
            return !node.isTextblock;
          });
        }
        if (!unfold.length && !stale.length) return null;
        const tr = foldTr(state);
        for (const p of [...unfold, ...stale]) setCollapsed(tr, p, false);
        return tr;
      },
    })];
  },
});
