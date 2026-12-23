/**
 * Formatting strip: a slim row of quiet icon buttons centered over the text column, grouped into
 * headings / inline marks / color / lists / blocks, with rarer tools in a "More" dropdown and a table
 * menu that appears while the caret is in a table. Every button has a WarmTooltip; active formats
 * render pressed. Tool, Drop, ColorMenu, LinkForm and formatState are shared with the selection bubble.
 */
import { useAutoHideToolbar } from "./toolbarSetting";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import {
  Ban, Baseline, BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, Bold, Check,
  ChevronDown, Code, Code2, Ellipsis, Globe, Heading1, Heading2, Heading3, Highlighter, Image, Info, Italic, Link2, List, ListChecks,
  ListCollapse, ListIndentDecrease, ListIndentIncrease, ListOrdered, Minus, PanelTop, Plus, Quote, RemoveFormatting,
  Strikethrough, Subscript, Superscript, Table, TextAlignCenter, TextAlignEnd, TextAlignStart, Trash, Underline, Video,
} from "lucide-react";
import { cx } from "../../components/ui";
import { WarmTooltip, WarmTooltipGroup } from "../../components/reactbits";
import type { ColorName } from "../../lib/palette";
import { Popover } from "./Popover";
import { MARK_COLORS } from "./formatting";
import { insertParsedEmbed, insertSavedMedia, parseEmbedInput, pickAndImportMedia } from "./media";
import { loadSpellSettings, onSpellSettings, setSpellSetting, spellSettings, type SpellSettings } from "./spell";
import s from "./editor.module.css";

export const ICON = 16;

export function formatState(ed: Editor) {
  const can = ed.can();
  return {
    h1: ed.isActive("heading", { level: 1 }),
    h2: ed.isActive("heading", { level: 2 }),
    h3: ed.isActive("heading", { level: 3 }),
    bold: ed.isActive("bold"),
    italic: ed.isActive("italic"),
    underline: ed.isActive("underline"),
    strike: ed.isActive("strike"),
    code: ed.isActive("code"),
    sub: ed.isActive("subscript"),
    sup: ed.isActive("superscript"),
    highlight: ed.isActive("highlight"),
    highlightColor: (ed.getAttributes("highlight").color as ColorName | null | undefined) ?? null,
    textColor: (ed.getAttributes("textColor").color as ColorName | null | undefined) ?? null,
    bullet: ed.isActive("bulletList"),
    ordered: ed.isActive("orderedList"),
    task: ed.isActive("taskList"),
    quote: ed.isActive("blockquote"),
    codeBlock: ed.isActive("codeBlock"),
    callout: ed.isActive("callout"),
    details: ed.isActive("details"),
    table: ed.isActive("table"),
    link: ed.isActive("link"),
    align: ed.isActive({ textAlign: "center" }) ? "center" : ed.isActive({ textAlign: "right" }) ? "right" : "left",
    canIndent: can.sinkListItem("listItem") || can.sinkListItem("taskItem"),
    canOutdent: can.liftListItem("listItem") || can.liftListItem("taskItem"),
  };
}
export type FormatState = ReturnType<typeof formatState>;

export function Tool({ label, shortcut, active, onClick, side = "bottom", menu, children }: {
  label: string; shortcut?: string; active: boolean; onClick: () => void; side?: "top" | "bottom";
  /** Opens a dropdown: a little wider, with a chevron. */
  menu?: boolean;
  children: ReactNode;
}) {
  return (
    <WarmTooltip content={label} shortcut={shortcut} side={side} size="sm">
      <button
        type="button"
        className={cx(s.tool, menu && s.toolMenu, active && s.toolOn)}
        aria-label={label}
        aria-pressed={menu ? undefined : active}
        aria-haspopup={menu ? "menu" : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
      >
        {children}
        {menu && <ChevronDown size={10} strokeWidth={2.5} className={s.toolChevron} aria-hidden />}
      </button>
    </WarmTooltip>
  );
}

export const Sep = () => <span className={s.toolSep} aria-hidden />;

/** A Tool that opens a dropdown below (or above, `up`) it. */
export function Drop({ label, shortcut, icon, active, side, up, align, className, children }: {
  label: string; shortcut?: string; icon: ReactNode; active?: boolean; side?: "top" | "bottom"; up?: boolean;
  align?: "left" | "right"; className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Popover
      open={open}
      onClose={close}
      align={align}
      className={cx(s.dropPop, up && s.popUp, className)}
      trigger={<Tool label={label} shortcut={shortcut} side={side} menu active={!!active || open} onClick={() => setOpen((o) => !o)}>{icon}</Tool>}
    >
      {open && children(close)}
    </Popover>
  );
}

/** A row in a dropdown menu: icon, label, optional shortcut. */
export function MenuRow({ icon, label, shortcut, active, disabled, onClick }: {
  icon: ReactNode; label: string; shortcut?: string; active?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={cx(s.menuRow, active && s.menuRowOn)}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <span className={s.menuRowIcon}>{icon}</span>
      <span className={s.menuRowLabel}>{label}</span>
      {shortcut && <kbd className={s.menuRowKey}>{shortcut}</kbd>}
    </button>
  );
}
export const MenuHead = ({ children }: { children: ReactNode }) => <div className={s.menuHead}>{children}</div>;

const cap = (c: string) => c[0].toUpperCase() + c.slice(1);

/** Palette swatches for highlight (marker tint) or text color. "None"/"Default" clears it. */
export function ColorMenu({ editor, kind, current, onDone }: {
  editor: Editor; kind: "highlight" | "text"; current: ColorName | null; onDone: () => void;
}) {
  const apply = (c: ColorName | null) => {
    const ch = editor.chain().focus();
    if (kind === "highlight") (c ? ch.setHighlight({ color: c }) : ch.unsetHighlight()).run();
    else (c ? ch.setTextColor(c) : ch.unsetTextColor()).run();
    onDone();
  };
  const isHl = kind === "highlight";
  return (
    <div className={s.swatches} role="menu" aria-label={isHl ? "Highlight color" : "Text color"}>
      <WarmTooltipGroup>
        <WarmTooltip content={isHl ? "No highlight" : "Default color"} size="sm">
          <button type="button" role="menuitemradio" aria-checked={!current} aria-label={isHl ? "No highlight" : "Default color"}
            className={cx(s.swatch, !current && s.swatchOn)} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(null)}>
            {isHl ? <Ban size={13} /> : <span className={s.swatchA}>A</span>}
          </button>
        </WarmTooltip>
        {MARK_COLORS.map((c) => (
          <WarmTooltip key={c} content={c === "gray" ? "Gray" : cap(c)} size="sm">
            <button type="button" role="menuitemradio" aria-checked={current === c} aria-label={cap(c)}
              className={cx(s.swatch, current === c && s.swatchOn)} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(c)}>
              {isHl
                ? <mark className={s.swatchMark} data-color={c}>A</mark>
                : <span className={s.swatchA} data-text-color={c}>A</span>}
            </button>
          </WarmTooltip>
        ))}
      </WarmTooltipGroup>
    </div>
  );
}

/** Highlight ▾ and Text color ▾, shared by the toolbar and the selection bubble. */
export function ColorTools({ editor, a, side, up }: { editor: Editor; a: FormatState; side?: "top" | "bottom"; up?: boolean }) {
  const I = ICON;
  return (
    <>
      <Drop label="Highlight" shortcut="Ctrl+Shift+H" side={side} up={up} active={a.highlight}
        icon={<Highlighter size={I} />}>
        {(close) => <ColorMenu editor={editor} kind="highlight" current={a.highlight ? a.highlightColor ?? "yellow" : null} onDone={close} />}
      </Drop>
      <Drop label="Text color" side={side} up={up} active={!!a.textColor}
        icon={<Baseline size={I} />}>
        {(close) => <ColorMenu editor={editor} kind="text" current={a.textColor} onDone={close} />}
      </Drop>
    </>
  );
}

export function Toolbar({ editor, linkOpen, setLinkOpen, embedOpen, setEmbedOpen, onMediaError, raised, trailing }: {
  editor: Editor;
  linkOpen: boolean;
  setLinkOpen: (v: boolean) => void;
  embedOpen: boolean;
  setEmbedOpen: (v: boolean) => void;
  onMediaError?: (msg: string) => void;
  /** The canvas is scrolled: show a hairline under the strip. */
  raised?: boolean;
  trailing?: ReactNode;
}) {
  const a = useEditorState({ editor, selector: ({ editor: ed }) => formatState(ed) });
  const autoHide = useAutoHideToolbar();
  const c = () => editor.chain().focus();
  const I = ICON;
  const S = 15;
  const insertMedia = (kind: "image" | "video") => {
    pickAndImportMedia(kind)
      .then((saved) => { if (saved) insertSavedMedia(editor, saved); })
      .catch((err) => onMediaError?.(err instanceof Error ? err.message : String(err)));
  };

  return (
    <div className={cx(s.toolbar, raised && s.toolbarRaised, autoHide && s.toolbarAutoHide)}>
      <div className={s.toolbarInner} role="toolbar" aria-label="Formatting">
        <WarmTooltipGroup>
          <Tool label="Heading 1" shortcut="Ctrl+Alt+1" active={a.h1} onClick={() => c().toggleHeading({ level: 1 }).run()}><Heading1 size={I} /></Tool>
          <Tool label="Heading 2" shortcut="Ctrl+Alt+2" active={a.h2} onClick={() => c().toggleHeading({ level: 2 }).run()}><Heading2 size={I} /></Tool>
          <Tool label="Heading 3" shortcut="Ctrl+Alt+3" active={a.h3} onClick={() => c().toggleHeading({ level: 3 }).run()}><Heading3 size={I} /></Tool>
          <Sep />
          <Tool label="Bold" shortcut="Ctrl+B" active={a.bold} onClick={() => c().toggleBold().run()}><Bold size={I} /></Tool>
          <Tool label="Italic" shortcut="Ctrl+I" active={a.italic} onClick={() => c().toggleItalic().run()}><Italic size={I} /></Tool>
          <Tool label="Underline" shortcut="Ctrl+U" active={a.underline} onClick={() => c().toggleUnderline().run()}><Underline size={I} /></Tool>
          <Tool label="Strikethrough" shortcut="Ctrl+Shift+S" active={a.strike} onClick={() => c().toggleStrike().run()}><Strikethrough size={I} /></Tool>
          <Tool label="Inline code" shortcut="Ctrl+E" active={a.code} onClick={() => c().toggleCode().run()}><Code size={I} /></Tool>
          <Sep />
          <ColorTools editor={editor} a={a} />
          <Sep />
          <Tool label="Bullet list" shortcut="Ctrl+Shift+8" active={a.bullet} onClick={() => c().toggleBulletList().run()}><List size={I} /></Tool>
          <Tool label="Numbered list" shortcut="Ctrl+Shift+7" active={a.ordered} onClick={() => c().toggleOrderedList().run()}><ListOrdered size={I} /></Tool>
          <Tool label="To-do list" shortcut="Ctrl+Shift+9" active={a.task} onClick={() => c().toggleTaskList().run()}><ListChecks size={I} /></Tool>
          <Sep />
          <Tool label="Quote" shortcut="Ctrl+Shift+B" active={a.quote} onClick={() => c().toggleBlockquote().run()}><Quote size={I} /></Tool>
          <Popover
            open={linkOpen}
            onClose={() => setLinkOpen(false)}
            trigger={
              <Tool label="Link" shortcut="Ctrl+K" active={a.link || linkOpen} onClick={() => setLinkOpen(!linkOpen)}><Link2 size={I} /></Tool>
            }
          >
            <LinkForm editor={editor} onDone={() => { setLinkOpen(false); editor.commands.focus(); }} />
          </Popover>
          <Popover
            open={embedOpen}
            onClose={() => setEmbedOpen(false)}
            trigger={
              <span style={{ display: "contents" }}>
                <Drop label="Insert" icon={<Plus size={I} />} active={embedOpen}>
                  {(close) => (
                    <>
                      <MenuHead>Media & embed</MenuHead>
                      <MenuRow icon={<Image size={S} />} label="Image…" onClick={() => { close(); insertMedia("image"); }} />
                      <MenuRow icon={<Video size={S} />} label="Video…" onClick={() => { close(); insertMedia("video"); }} />
                      <MenuRow icon={<Globe size={S} />} label="Embed URL…" onClick={() => { close(); setEmbedOpen(true); }} />
                    </>
                  )}
                </Drop>
              </span>
            }
          >
            <EmbedForm editor={editor} onDone={() => { setEmbedOpen(false); editor.commands.focus(); }} />
          </Popover>
          <Drop label="More formatting" icon={<Ellipsis size={I} />} active={a.codeBlock || a.callout || a.details || a.sub || a.sup}>
            {(close) => {
              const run = (f: () => void) => () => { f(); close(); };
              return (
                <>
                  <MenuHead>Blocks</MenuHead>
                  <MenuRow icon={<Code2 size={S} />} label="Code block" shortcut="Ctrl+Alt+C" active={a.codeBlock} onClick={run(() => c().toggleCodeBlock().run())} />
                  <MenuRow icon={<Info size={S} />} label="Callout" active={a.callout} onClick={run(() => c().toggleCallout("note").run())} />
                  <MenuRow icon={<ListCollapse size={S} />} label="Toggle block" active={a.details} onClick={run(() => (a.details ? c().unsetDetails() : c().setDetails()).run())} />
                  <MenuRow icon={<Table size={S} />} label="Table" disabled={a.table} onClick={run(() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())} />
                  <MenuRow icon={<Minus size={S} />} label="Divider" shortcut="---" onClick={run(() => c().setHorizontalRule().run())} />
                  <MenuHead>Text</MenuHead>
                  <MenuRow icon={<Subscript size={S} />} label="Subscript" shortcut="Ctrl+," active={a.sub} onClick={run(() => c().toggleSubscript().run())} />
                  <MenuRow icon={<Superscript size={S} />} label="Superscript" shortcut="Ctrl+Shift+." active={a.sup} onClick={run(() => c().toggleSuperscript().run())} />
                  <MenuRow icon={<RemoveFormatting size={S} />} label="Clear formatting" shortcut="Ctrl+Shift+X" onClick={run(() => c().clearFormatting().run())} />
                  <MenuHead>Align</MenuHead>
                  <MenuRow icon={<TextAlignStart size={S} />} label="Align left" shortcut="Ctrl+Shift+L" active={a.align === "left"} onClick={run(() => c().setTextAlign("left").run())} />
                  <MenuRow icon={<TextAlignCenter size={S} />} label="Align center" shortcut="Ctrl+Shift+E" active={a.align === "center"} onClick={run(() => c().setTextAlign("center").run())} />
                  <MenuRow icon={<TextAlignEnd size={S} />} label="Align right" shortcut="Ctrl+Shift+R" active={a.align === "right"} onClick={run(() => c().setTextAlign("right").run())} />
                  <MenuHead>List</MenuHead>
                  <MenuRow icon={<ListIndentIncrease size={S} />} label="Indent" shortcut="Tab" disabled={!a.canIndent}
                    onClick={run(() => { if (!c().sinkListItem("listItem").run()) c().sinkListItem("taskItem").run(); })} />
                  <MenuRow icon={<ListIndentDecrease size={S} />} label="Outdent" shortcut="Shift+Tab" disabled={!a.canOutdent}
                    onClick={run(() => { if (!c().liftListItem("listItem").run()) c().liftListItem("taskItem").run(); })} />
                </>
              );
            }}
          </Drop>
          {a.table && (
            <>
              <Sep />
              <Drop label="Table" icon={<Table size={I} />} active>
                {(close) => {
                  const run = (f: () => void) => () => { f(); close(); };
                  return (
                    <>
                      <MenuRow icon={<BetweenHorizontalStart size={S} />} label="Add row above" onClick={run(() => c().addRowBefore().run())} />
                      <MenuRow icon={<BetweenHorizontalEnd size={S} />} label="Add row below" onClick={run(() => c().addRowAfter().run())} />
                      <MenuRow icon={<BetweenVerticalStart size={S} />} label="Add column left" onClick={run(() => c().addColumnBefore().run())} />
                      <MenuRow icon={<BetweenVerticalEnd size={S} />} label="Add column right" onClick={run(() => c().addColumnAfter().run())} />
                      <MenuRow icon={<PanelTop size={S} />} label="Toggle header row" onClick={run(() => c().toggleHeaderRow().run())} />
                      <MenuHead>Remove</MenuHead>
                      <MenuRow icon={<Minus size={S} />} label="Delete row" onClick={run(() => c().deleteRow().run())} />
                      <MenuRow icon={<Minus size={S} className={s.rot90} />} label="Delete column" onClick={run(() => c().deleteColumn().run())} />
                      <MenuRow icon={<Trash size={S} />} label="Delete table" onClick={run(() => c().deleteTable().run())} />
                    </>
                  );
                }}
              </Drop>
            </>
          )}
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

/** Paste a YouTube, Vimeo, Loom, Figma, Spotify, CodePen, direct media, or any HTTPS URL to embed it. */
export function EmbedForm({ editor, onDone, className }: { editor: Editor; onDone: () => void; className?: string }) {
  const [url, setUrl] = useState("");
  const [err, setErr] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);

  const apply = () => {
    const parsed = parseEmbedInput(url);
    if (!parsed) {
      setErr("Enter a valid https:// URL or iframe snippet.");
      return;
    }
    insertParsedEmbed(editor, parsed);
    onDone();
  };

  return (
    <form className={cx(s.embedForm, className)} onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <div className={s.embedRow}>
        <input
          ref={ref}
          className={s.linkInput}
          placeholder="YouTube, Figma, Spotify, or any URL…"
          value={url}
          onChange={(e) => { setUrl(e.target.value); if (err) setErr(""); }}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); } }}
          aria-label="Embed URL"
        />
        <button type="submit" className={s.linkBtn}>Embed</button>
      </div>
      {err
        ? <div className={s.embedErr}>{err}</div>
        : <div className={s.embedHint}>Supports YouTube, Vimeo, Loom, Figma, Spotify, CodePen, image/video links, and HTTPS pages.</div>}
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
  const row = (key: keyof SpellSettings, label: string) => (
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
      {row("spellcheck", "Check spelling")}
      {row("autocorrect", "Autocorrect")}
    </Popover>
  );
}
