/**
 * Rich formatting for notes: colored highlight and text color (palette names, styled by theme-aware
 * CSS, never raw hex in the doc), callouts, toggles, tables, alignment, sub/superscript, labeled code
 * blocks. `richExtensions()` is the schema shared by the editor and the read-only trash preview, so
 * everything a note can contain also renders there.
 */
import { Extension, InputRule, Mark, Node, mergeAttributes, type AnyExtension } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Highlight } from "@tiptap/extension-highlight";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { TextAlign } from "@tiptap/extension-text-align";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { CodeBlock } from "@tiptap/extension-code-block";
import { COLOR_NAMES, type ColorName } from "../../lib/palette";
import { NoteEmbed, NoteImage, NoteVideo } from "./mediaNodes";

/** Palette names offered for highlight and text color (gray reads as "muted"). */
export const MARK_COLORS: readonly ColorName[] = COLOR_NAMES;
const isColor = (v: unknown): v is ColorName => typeof v === "string" && (COLOR_NAMES as string[]).includes(v);

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    textColor: {
      setTextColor: (color: ColorName) => ReturnType;
      unsetTextColor: () => ReturnType;
    };
    callout: {
      toggleCallout: (kind?: CalloutKind) => ReturnType;
      setCalloutKind: (kind: CalloutKind) => ReturnType;
    };
    clearFormatting: {
      clearFormatting: () => ReturnType;
    };
  }
}

/* ------------------------------------------------------------------ highlight + text color */

/** Highlight whose color is a palette name (data-color), tinted per theme in CSS. `==text==` works. */
const ColorHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el: HTMLElement) => (isColor(el.getAttribute("data-color")) ? el.getAttribute("data-color") : null),
        renderHTML: (attrs: Record<string, unknown>) => (isColor(attrs.color) ? { "data-color": attrs.color } : {}),
      },
    };
  },
}).configure({ multicolor: true });

export const TextColor = Mark.create({
  name: "textColor",
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-text-color"),
        renderHTML: (attrs: Record<string, unknown>) => ({ "data-text-color": attrs.color }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-text-color]", getAttrs: (el) => (isColor((el as HTMLElement).getAttribute("data-text-color")) ? null : false) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
  addCommands() {
    return {
      setTextColor: (color) => ({ commands }) => commands.setMark(this.name, { color }),
      unsetTextColor: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

/* ------------------------------------------------------------------ callouts */

export type CalloutKind = "note" | "info" | "warning" | "success";
export const CALLOUT_KINDS: readonly CalloutKind[] = ["note", "info", "warning", "success"];
const isKind = (v: unknown): v is CalloutKind => typeof v === "string" && (CALLOUT_KINDS as string[]).includes(v);
const KIND_ALIASES: Record<string, CalloutKind> = {
  note: "note", abstract: "note", quote: "note", info: "info", tip: "info", todo: "info", hint: "info",
  warning: "warning", caution: "warning", danger: "warning", important: "warning", attention: "warning",
  success: "success", check: "success", done: "success",
};

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: "note",
        parseHTML: (el: HTMLElement) => (isKind(el.getAttribute("data-callout")) ? el.getAttribute("data-callout") : "note"),
        renderHTML: (attrs: Record<string, unknown>) => ({ "data-callout": isKind(attrs.kind) ? attrs.kind : "note" }),
      },
    };
  },
  parseHTML() { return [{ tag: "div[data-callout]" }]; },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "callout" }), 0];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement("div");
      dom.setAttribute("data-type", "callout");
      const icon = document.createElement("button");
      icon.type = "button";
      icon.contentEditable = "false";
      icon.tabIndex = -1;
      icon.setAttribute("data-callout-icon", "");
      const content = document.createElement("div");
      content.setAttribute("data-callout-body", "");
      dom.append(icon, content);
      let kind: CalloutKind = isKind(node.attrs.kind) ? node.attrs.kind : "note";
      const paint = () => {
        dom.setAttribute("data-callout", kind);
        icon.setAttribute("aria-label", `${kind[0].toUpperCase()}${kind.slice(1)} callout. Click to change`);
        icon.title = "Change callout type";
      };
      paint();
      // Clicking the icon cycles note -> info -> warning -> success.
      icon.addEventListener("mousedown", (e) => {
        e.preventDefault();
        if (!editor.isEditable) return;
        const pos = typeof getPos === "function" ? getPos() : undefined;
        if (pos === undefined) return;
        const next = CALLOUT_KINDS[(CALLOUT_KINDS.indexOf(kind) + 1) % CALLOUT_KINDS.length];
        editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "kind", next));
      });
      return {
        dom,
        contentDOM: content,
        update: (n) => {
          if (n.type.name !== "callout") return false;
          kind = isKind(n.attrs.kind) ? n.attrs.kind : "note";
          paint();
          return true;
        },
        ignoreMutation: (m) => m.type !== "selection" && !content.contains(m.target),
      };
    };
  },
  addCommands() {
    return {
      toggleCallout: (kind = "note") => ({ commands, editor }) =>
        editor.isActive(this.name) ? commands.lift(this.name) : commands.wrapIn(this.name, { kind }),
      setCalloutKind: (kind) => ({ commands }) => commands.updateAttributes(this.name, { kind }),
    };
  },
  addInputRules() {
    // Obsidian syntax: "> [!warning] " at the start of a quote turns the quote into that callout.
    return [
      new InputRule({
        find: /^\[!(\w+)\]\s$/,
        handler: ({ state, range, match }) => {
          const kind = KIND_ALIASES[(match[1] ?? "").toLowerCase()];
          const $from = state.doc.resolve(range.from);
          if (!kind || $from.depth < 2 || $from.node(-1).type.name !== "blockquote" || $from.index(-1) !== 0) return null;
          const { tr } = state;
          tr.delete(range.from, range.to);
          tr.setNodeMarkup($from.before(-1), this.type, { kind });
        },
      }),
    ];
  },
});

/* ------------------------------------------------------------------ code block with a language label */

/** `pre[data-language]` lets CSS show the language (from ```lang) in the corner. */
const LabeledCodeBlock = CodeBlock.extend({
  renderHTML({ node, HTMLAttributes }) {
    const lang = (node.attrs.language as string | null) || null;
    return [
      "pre",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, lang ? { "data-language": lang } : {}),
      ["code", { class: lang ? this.options.languageClassPrefix + lang : null }, 0],
    ];
  },
});

/* ------------------------------------------------------------------ clear formatting */

/** Ctrl+Shift+X removes every inline mark (bold, color, highlight, link...) from the selection. */
const ClearFormatting = Extension.create({
  name: "noirClearFormatting",
  addCommands() {
    return { clearFormatting: () => ({ chain }) => chain().unsetAllMarks().run() };
  },
  addKeyboardShortcuts() {
    return { "Mod-Shift-x": () => this.editor.commands.clearFormatting() };
  },
});

/* ------------------------------------------------------------------ the shared schema */

export function richExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      codeBlock: false,
      // StarterKit v3 bundles Link and Underline; configure them here rather than registering twice.
      link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" },
    }),
    LabeledCodeBlock,
    TaskList,
    TaskItem.configure({ nested: true }),
    ColorHighlight,
    TextColor,
    Subscript,
    // Ctrl+. folds (folding.ts), so superscript moves to Ctrl+Shift+.
    Superscript.extend({ addKeyboardShortcuts() { return { "Mod-Shift-.": () => this.editor.commands.toggleSuperscript() }; } }),
    TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
    Table.configure({ resizable: false, HTMLAttributes: { class: "noir-table" } }),
    TableRow,
    TableHeader,
    TableCell,
    Details.configure({ persist: true, openWithoutDelay: true }),
    DetailsSummary,
    DetailsContent,
    Callout,
    NoteImage,
    NoteVideo,
    NoteEmbed,
    ClearFormatting,
  ];
}
