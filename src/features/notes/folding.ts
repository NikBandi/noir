/**
 * Obsidian-style folding. List items (bullet, ordered, task) with nested lists and top-level headings
 * (their section up to the next heading of the same or higher level) get a gutter chevron. The
 * folded state is a `collapsed` node attribute, so it is saved with the note's JSON.
 */
import { Extension } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { motionAllowed } from "../../components/caret";
import s from "./editor.module.css";

const ITEM_TYPES = new Set(["listItem", "taskItem"]);
const FOLD_MS = 180;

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

function findFolds(doc: PMNode): Fold[] {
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

const key = new PluginKey<DecorationSet>("noirFolding");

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
    // Keep the caret out of the about-to-hide range.
    const sel = view.state.selection;
    const inside = sel.from > f.from && sel.from < f.to;
    const commit = () => {
      const tr = setCollapsed(view.state.tr, f.pos, true);
      if (inside) tr.setSelection(TextSelection.near(tr.doc.resolve(f.from), -1));
      view.dispatch(tr);
      els.forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
    };
    if (!els.length) { commit(); return true; }
    let left = els.length;
    for (const el of els) {
      const h = el.offsetHeight;
      el.style.overflow = "hidden";
      el.animate(
        [{ height: `${h}px`, opacity: 1 }, { height: "0px", opacity: 0, marginTop: "0px", marginBottom: "0px" }],
        { duration: FOLD_MS, easing: "cubic-bezier(0.3, 0, 0.2, 1)", fill: "forwards" },
      ).finished.then(() => {
        el.style.overflow = "";
        if (--left === 0) commit();
      }).catch(() => { el.style.overflow = ""; });
    }
    return true;
  }
  view.dispatch(setCollapsed(view.state.tr, f.pos, false));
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

export const Folding = Extension.create({
  name: "noirFolding",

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
    return { "Mod-.": run, "Mod-Shift-[": run, "Mod-{": run, "Mod-Shift-{": run };
  },

  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state) => decorate(state.doc),
        apply: (tr, old) => (tr.docChanged ? decorate(tr.doc) : old),
      },
      props: { decorations: (state) => key.getState(state) },
      // If the caret ends up inside folded content (arrow keys, search, undo), unfold around it.
      appendTransaction: (trs, _old, state) => {
        if (!trs.some((t) => t.selectionSet || t.docChanged)) return null;
        const head = state.selection.head;
        const hit = findFolds(state.doc).filter((f) => f.collapsed && head > f.from && head < f.to);
        if (!hit.length) return null;
        const tr = state.tr;
        for (const f of hit) setCollapsed(tr, f.pos, false);
        return tr;
      },
    })];
  },
});
