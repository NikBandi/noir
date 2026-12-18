/**
 * Formatting strip: a slim row of quiet icon buttons centered over the text column.
 * Every button has a WarmTooltip; active formats render pressed. Tool, LinkForm and
 * formatState are shared with the selection bubble.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import {
  Bold, Check, Code, Code2, Heading1, Heading2, Italic, Link2, List, ListChecks, ListOrdered, Quote, Strikethrough,
} from "lucide-react";
import { cx } from "../../components/ui";
import { WarmTooltip, WarmTooltipGroup } from "../../components/reactbits";
import { Popover } from "./Popover";
import { loadSpellSettings, onSpellSettings, setSpellSetting, spellSettings, type SpellSettings } from "./spell";
import s from "./editor.module.css";

export const ICON = 16;

export function formatState(ed: Editor) {
  return {
    h1: ed.isActive("heading", { level: 1 }),
    h2: ed.isActive("heading", { level: 2 }),
    bold: ed.isActive("bold"),
    italic: ed.isActive("italic"),
    strike: ed.isActive("strike"),
    code: ed.isActive("code"),
    bullet: ed.isActive("bulletList"),
    ordered: ed.isActive("orderedList"),
    task: ed.isActive("taskList"),
    quote: ed.isActive("blockquote"),
    codeBlock: ed.isActive("codeBlock"),
    link: ed.isActive("link"),
  };
}
export type FormatState = ReturnType<typeof formatState>;

export function Tool({ label, shortcut, active, onClick, side = "bottom", children }: {
  label: string; shortcut?: string; active: boolean; onClick: () => void; side?: "top" | "bottom"; children: ReactNode;
}) {
  return (
    <WarmTooltip content={label} shortcut={shortcut} side={side} size="sm">
      <button
        type="button"
        className={cx(s.tool, active && s.toolOn)}
        aria-label={label}
        aria-pressed={active}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
      >
        {children}
      </button>
    </WarmTooltip>
  );
}

export const Sep = () => <span className={s.toolSep} aria-hidden />;

export function Toolbar({ editor, linkOpen, setLinkOpen, raised, trailing }: {
  editor: Editor;
  linkOpen: boolean;
  setLinkOpen: (v: boolean) => void;
  /** The canvas is scrolled: show a hairline under the strip. */
  raised?: boolean;
  trailing?: ReactNode;
}) {
  const a = useEditorState({ editor, selector: ({ editor: ed }) => formatState(ed) });
  const c = () => editor.chain().focus();
  const I = ICON;

  return (
    <div className={cx(s.toolbar, raised && s.toolbarRaised)}>
      <div className={s.toolbarInner} role="toolbar" aria-label="Formatting">
        <WarmTooltipGroup>
          <Tool label="Heading 1" shortcut="Ctrl+Alt+1" active={a.h1} onClick={() => c().toggleHeading({ level: 1 }).run()}><Heading1 size={I} /></Tool>
          <Tool label="Heading 2" shortcut="Ctrl+Alt+2" active={a.h2} onClick={() => c().toggleHeading({ level: 2 }).run()}><Heading2 size={I} /></Tool>
          <Sep />
          <Tool label="Bold" shortcut="Ctrl+B" active={a.bold} onClick={() => c().toggleBold().run()}><Bold size={I} /></Tool>
          <Tool label="Italic" shortcut="Ctrl+I" active={a.italic} onClick={() => c().toggleItalic().run()}><Italic size={I} /></Tool>
          <Tool label="Strikethrough" shortcut="Ctrl+Shift+S" active={a.strike} onClick={() => c().toggleStrike().run()}><Strikethrough size={I} /></Tool>
          <Tool label="Inline code" shortcut="Ctrl+E" active={a.code} onClick={() => c().toggleCode().run()}><Code size={I} /></Tool>
          <Sep />
          <Tool label="Bullet list" shortcut="Ctrl+Shift+8" active={a.bullet} onClick={() => c().toggleBulletList().run()}><List size={I} /></Tool>
          <Tool label="Numbered list" shortcut="Ctrl+Shift+7" active={a.ordered} onClick={() => c().toggleOrderedList().run()}><ListOrdered size={I} /></Tool>
          <Tool label="To-do list" shortcut="Ctrl+Shift+9" active={a.task} onClick={() => c().toggleTaskList().run()}><ListChecks size={I} /></Tool>
          <Sep />
          <Tool label="Quote" shortcut="Ctrl+Shift+B" active={a.quote} onClick={() => c().toggleBlockquote().run()}><Quote size={I} /></Tool>
          <Tool label="Code block" shortcut="Ctrl+Alt+C" active={a.codeBlock} onClick={() => c().toggleCodeBlock().run()}><Code2 size={I} /></Tool>
          <Popover
            open={linkOpen}
            onClose={() => setLinkOpen(false)}
            trigger={
              <Tool label="Link" shortcut="Ctrl+K" active={a.link || linkOpen} onClick={() => setLinkOpen(!linkOpen)}><Link2 size={I} /></Tool>
            }
          >
            <LinkForm editor={editor} onDone={() => { setLinkOpen(false); editor.commands.focus(); }} />
          </Popover>
        </WarmTooltipGroup>
        {trailing && <div className={s.toolTrailing}>{trailing}</div>}
      </div>
    </div>
  );
}

export function LinkForm({ editor, onDone, className }: { editor: Editor; onDone: () => void; className?: string }) {
  const current = (editor.getAttributes("link").href as string | undefined) ?? "";
  const [url, setUrl] = useState(current);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);

  const apply = () => {
    const raw = url.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!raw) { chain.unsetLink().run(); onDone(); return; }
    const href = /^[a-z][\w+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    if (editor.state.selection.empty && !editor.isActive("link")) {
      chain.insertContent({ type: "text", text: raw, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.setLink({ href }).run();
    }
    onDone();
  };

  return (
    <form className={cx(s.linkForm, className)} onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <input
        ref={ref}
        className={s.linkInput}
        placeholder="Paste or type a link"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); } }}
        aria-label="Link URL"
      />
      <button type="submit" className={s.linkBtn}>{url.trim() ? "Apply" : current ? "Remove" : "Apply"}</button>
    </form>
  );
}

/** "Aa ✓": spellcheck and autocorrect switches (settings notes.spellcheck / notes.autocorrect). */
export function SpellMenu() {
  const [open, setOpen] = useState(false);
  const [cfg, setCfg] = useState<SpellSettings>(spellSettings);
  useEffect(() => {
    const off = onSpellSettings(setCfg);
    loadSpellSettings().then(() => setCfg(spellSettings())).catch(console.error);
    return off;
  }, []);
  const on = cfg.spellcheck || cfg.autocorrect;
  const row = (key: keyof SpellSettings, label: string, hint: string) => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={cfg[key]}
      className={s.spellItem}
      onClick={() => setSpellSetting(key, !cfg[key])}
    >
      <span className={cx(s.spellBox, cfg[key] && s.spellBoxOn)} aria-hidden>{cfg[key] && <Check size={11} strokeWidth={3} />}</span>
      <span className={s.spellText}>
        <span>{label}</span>
        <span className={s.spellHint}>{hint}</span>
      </span>
    </button>
  );
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      align="right"
      trigger={
        <WarmTooltip content="Spelling" side="bottom" size="sm">
          <button
            type="button"
            className={cx(s.tool, s.spellTool, open && s.toolOn, !on && s.spellOff)}
            aria-label="Spelling options"
            aria-haspopup="menu"
            aria-expanded={open}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen((o) => !o)}
          >
            <span className={s.spellAa}>Aa</span>
            <Check size={10} strokeWidth={3} />
          </button>
        </WarmTooltip>
      }
    >
      {row("spellcheck", "Check spelling", "Underline unknown words")}
      {row("autocorrect", "Autocorrect", "Fix typos as you type")}
    </Popover>
  );
}
