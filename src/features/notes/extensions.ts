/** Editor extras on top of StarterKit's markdown input rules: Obsidian-style "- [ ] " and Tab handling. */
import { Extension, InputRule } from "@tiptap/react";

/**
 * Typing "[ ] " or "[x] " at the start of a bullet item ("- [ ] ") turns it into a to-do,
 * as in Obsidian. Outside bullet lists TaskItem's own "[ ] " rule applies.
 */
export const MarkdownExtras = Extension.create({
  name: "noirMarkdownExtras",
  priority: 1000,
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth < 2 || $from.index(-1) !== 0) return null;
          if ($from.node(-1).type.name !== "listItem" || $from.node(-2).type.name !== "bulletList") return null;
          const checked = (match[1] ?? "").toLowerCase() === "x";
          chain().deleteRange(range).toggleTaskList().updateAttributes("taskItem", { checked }).run();
        },
      }),
    ];
  },
});

/**
 * Runs after the list keymaps (low priority): inside a list Tab/Shift+Tab never leave the editor,
 * even when the item can't indent further; in a code block Tab inserts a tab character.
 */
export const TabKeys = Extension.create({
  name: "noirTabKeys",
  priority: 10,
  addKeyboardShortcuts() {
    const inList = () => this.editor.isActive("listItem") || this.editor.isActive("taskItem");
    return {
      Tab: () => (this.editor.isActive("codeBlock") ? this.editor.commands.insertContent("\t") : inList()),
      "Shift-Tab": () => inList() || this.editor.isActive("codeBlock"),
    };
  },
});
