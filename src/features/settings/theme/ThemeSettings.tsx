import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, MoreHorizontal, Paintbrush } from "lucide-react";
import { Button, Checkbox, IconButton, Input, cx } from "../../../components/ui";
import { RubberSegment } from "../../../components/reactbits";
import { SYSTEM, useTheme } from "../../../app/theme";
import { contrastRatio } from "../../../lib/palette";
import { fade, spring, useReduceMotion } from "../../../lib/motion";
import {
  PRIMARY_KEYS, SECONDARY_KEYS, TOKEN_KEYS, TOKEN_LABELS, deriveColors, exportTheme, importTheme, themeIsDark,
  type Theme, type ThemeColors, type TokenKey,
} from "./themes";
import { previewColors, revertPreview } from "./preview";
import { Collapse, SettingBlock } from "../search";
import s from "./ThemeSettings.module.css";

const newId = () => "custom-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const HEX = /^#[0-9a-f]{6}$/i;
/** Cards shown before "Show all". */
const FIRST = 8;
/** Hover must rest this long before the app previews a card, so sweeping across the grid doesn't strobe. */
const HOVER_MS = 220;

type Tone = "dark" | "light";

/* ---------- Card ---------- */

function Swatch({ c }: { c: ThemeColors }) {
  return (
    <div className={s.preview} style={{ background: c.bg, borderColor: c.line }} aria-hidden>
      <div className={s.pvSurface} style={{ background: c.surface }}>
        <span className={s.pvLine} style={{ background: c.fg }} />
        <span className={s.pvLine} style={{ background: c.muted, width: "55%" }} />
      </div>
      <span className={s.pvDot} style={{ background: c.accent }} />
    </div>
  );
}

function Card({ th, on, tag, onPick, onHover, onLeave }: {
  th: Theme; on: boolean; tag?: string; onPick: () => void; onHover: () => void; onLeave: () => void;
}) {
  return (
    <button type="button" className={cx(s.card, on && s.cardOn)} aria-pressed={on} onClick={onPick}
      onPointerEnter={onHover} onPointerLeave={onLeave} onFocus={onHover} onBlur={onLeave} title={th.name}>
      <Swatch c={th.colors} />
      <span className={s.cardFoot}>
        <span className={s.cardName}>{th.name}</span>
        {tag && <span className={s.cardTag}>{tag}</span>}
        {on && <Check size={13} className={s.check} aria-hidden />}
      </span>
    </button>
  );
}

/* ---------- Color field ---------- */

function ColorField({ label, value, onChange, big }: { label: string; value: string; onChange: (hex: string) => void; big?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = (v: string) => {
    const h = (v.startsWith("#") ? v : "#" + v).toLowerCase();
    if (HEX.test(h)) onChange(h); else setText(value);
  };
  return (
    <div className={cx(s.field, big && s.fieldBig)}>
      <label className={s.swatchWrap} style={{ background: value }}>
        <input type="color" className={s.colorInput} value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />
      </label>
      <div className={s.fieldText}>
        <span className={s.fieldLabel}>{label}</span>
        <input className={s.hex} value={text} spellCheck={false} maxLength={7} aria-label={`${label} hex`}
          onChange={(e) => { setText(e.target.value); if (HEX.test(e.target.value)) onChange(e.target.value.toLowerCase()); }}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === "Enter") commit((e.target as HTMLInputElement).value); }} />
      </div>
    </div>
  );
}

/* ---------- Editor ---------- */

interface Draft { base: Theme; editingId: string | null; name: string; colors: ThemeColors; locked: TokenKey[] }

function Editor({ draft, setDraft, onSave, onCancel, onDelete }: {
  draft: Draft; setDraft: (d: Draft) => void; onSave: () => void; onCancel: () => void; onDelete: (() => void) | null;
}) {
  const [advanced, setAdvanced] = useState(false);
  const c = draft.colors;

  const setToken = (k: TokenKey, hex: string) => {
    if ((PRIMARY_KEYS as readonly TokenKey[]).includes(k)) {
      const next = { ...c, [k]: hex };
      const derived = deriveColors(next.bg, next.fg, next.accent);
      // Re-derive everything the user hasn't pinned by hand in Advanced.
      const colors = Object.fromEntries(TOKEN_KEYS.map((t) => [t, draft.locked.includes(t) ? next[t] : derived[t]])) as ThemeColors;
      setDraft({ ...draft, colors });
    } else {
      setDraft({ ...draft, colors: { ...c, [k]: hex }, locked: draft.locked.includes(k) ? draft.locked : [...draft.locked, k] });
    }
  };

  const lowContrast = contrastRatio(c.fg, c.bg) < 4.5;
  const name = draft.name.trim();

  return (
    <div className={s.editor}>
      <div className={s.primaries}>
        <ColorField big label="Background" value={c.bg} onChange={(h) => setToken("bg", h)} />
        <ColorField big label="Text" value={c.fg} onChange={(h) => setToken("fg", h)} />
        <ColorField big label="Accent" value={c.accent} onChange={(h) => setToken("accent", h)} />
      </div>
      {lowContrast && (
        <div className={s.note}>
          <span className={s.warn}>Text is hard to read on this background ({contrastRatio(c.fg, c.bg).toFixed(1)}:1). Aim for 4.5:1.</span>
        </div>
      )}

      <button type="button" className={s.disclosure} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        {advanced ? "Hide advanced" : "Advanced"}
      </button>
      <Collapse open={advanced}>
        <div className={s.tokens}>
          {SECONDARY_KEYS.map((k) => (
            <ColorField key={k} label={TOKEN_LABELS[k] + (draft.locked.includes(k) ? " · set" : "")} value={c[k]} onChange={(h) => setToken(k, h)} />
          ))}
        </div>
      </Collapse>

      <div className={s.editorFoot}>
        <Input value={draft.name} aria-label="Theme name" placeholder="Theme name" maxLength={40}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === "Enter" && name) onSave(); }} />
        <Button size="sm" onClick={onSave} disabled={!name}>{draft.editingId ? "Save" : "Save theme"}</Button>
        <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, colors: { ...draft.base.colors }, locked: [] })}>Reset</Button>
        {onDelete && <Button size="sm" variant="ghost" onClick={onDelete}>Delete</Button>}
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/* ---------- "…" menu ---------- */

function MoreMenu({ onExport, onImport }: { onExport: () => void; onImport: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReduceMotion();
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <div className={s.more} ref={ref}>
      <IconButton label="More theme options" size="sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreHorizontal size={16} />
      </IconButton>
      <AnimatePresence>
        {open && (
          <motion.div role="menu" className={s.menu}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
            transition={reduce ? fade : spring.snappy}>
            <button role="menuitem" type="button" className={s.menuItem} onClick={pick(onExport)}>Copy theme code</button>
            <button role="menuitem" type="button" className={s.menuItem} onClick={pick(onImport)}>Import theme code…</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ---------- Main ---------- */

export function ThemeSettings() {
  const t = useTheme();
  const following = t.active === SYSTEM;
  const [tone, setTone] = useState<Tone>(t.resolved);
  const [showAll, setShowAll] = useState(false);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const [importing, setImporting] = useState(false);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  /* Hover preview. `themeRef` always holds the committed theme so a revert never paints a stale one. */
  const themeRef = useRef(t.theme);
  themeRef.current = t.theme;
  const previewing = useRef(false);
  const hoverTimer = useRef(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** Keeps the editor rendered through its collapse-out after the draft closes. */
  const lastDraft = useRef(draft);
  if (draft) lastDraft.current = draft;

  const hover = (th: Theme) => {
    if (draftRef.current) return;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      if (th.id === themeRef.current.id && !previewing.current) return;
      previewColors(th.colors);
      previewing.current = true;
    }, HOVER_MS);
  };
  const leave = () => {
    window.clearTimeout(hoverTimer.current);
    if (draftRef.current || !previewing.current) return;
    previewing.current = false;
    revertPreview(themeRef.current);
  };
  // Leaving Settings mid-preview or mid-edit restores the committed theme.
  useEffect(() => () => {
    window.clearTimeout(hoverTimer.current);
    if (previewing.current) revertPreview(themeRef.current, false);
  }, []);

  /* Draft edits paint live (no crossfade: color drags are continuous). */
  const setDraft = (d: Draft | null) => {
    setDraftState(d);
    if (d) { previewColors(d.colors, false); previewing.current = true; }
  };
  const closeDraft = () => {
    setDraftState(null);
    previewing.current = false;
    revertPreview(themeRef.current);
  };

  const pick = (th: Theme) => {
    window.clearTimeout(hoverTimer.current);
    previewing.current = false; // the provider repaints with the committed choice
    if (following) {
      const pair = themeIsDark(th) ? { ...t.systemPair, dark: th.id } : { ...t.systemPair, light: th.id };
      t.setSystemPair(pair);
    } else {
      t.setActive(th.id);
    }
    // Clicking the already-active theme leaves no state change to trigger a repaint; restore it by hand.
    if (th.id === themeRef.current.id) revertPreview(th, false);
  };

  const startCustomize = () => {
    const base = t.theme;
    const own = t.custom.some((x) => x.id === base.id);
    setMsg(null);
    setDraft({ base, editingId: own ? base.id : null, name: own ? base.name : `${base.name} custom`, colors: { ...base.colors }, locked: [] });
  };
  const save = () => {
    if (!draft) return;
    const th: Theme = { id: draft.editingId ?? newId(), name: draft.name.trim().slice(0, 40), group: "Custom", colors: draft.colors };
    t.saveCustom(th);
    if (following) t.setSystemPair(themeIsDark(th) ? { ...t.systemPair, dark: th.id } : { ...t.systemPair, light: th.id });
    else t.setActive(th.id);
    // Following Windows with a theme for the other mode: nothing repaints on its own, so drop the draft paint.
    if (following && themeIsDark(th) !== (t.resolved === "dark")) revertPreview(t.theme);
    setTone(themeIsDark(th) ? "dark" : "light");
    setDraftState(null);
    previewing.current = false;
    setMsg(`Saved “${th.name}”.`);
  };
  const remove = () => {
    if (!draft?.editingId) return;
    t.deleteCustom(draft.editingId);
    setDraftState(null);
    previewing.current = false;
    setMsg(`Deleted “${draft.name}”.`);
  };

  const doExport = async () => {
    const str = exportTheme(draft ? { ...draft.base, name: draft.name, colors: draft.colors } : t.theme);
    try { await navigator.clipboard.writeText(str); setMsg("Copied"); }
    catch { setImporting(true); setCode(str); setMsg("Copy the code from the box."); }
  };
  const doImport = () => {
    const th = importTheme(code);
    if (!th) { setMsg("That code isn't a valid Noir theme."); return; }
    const full: Theme = { ...th, id: newId(), group: "Custom" };
    t.saveCustom(full);
    if (!following) t.setActive(full.id);
    setTone(themeIsDark(full) ? "dark" : "light");
    setCode("");
    setImporting(false);
    setMsg(`Imported “${full.name}”.`);
  };

  /* Card list: your own themes first, then built-ins, filtered by tone. */
  const selected = (id: string) => (following ? id === t.systemPair.light || id === t.systemPair.dark : id === t.active);
  const list = [...t.custom, ...t.themes.filter((x) => x.group !== "Custom")].filter((x) => (themeIsDark(x) ? "dark" : "light") === tone);
  const first = list.slice(0, FIRST);
  const rest = list.slice(FIRST);
  // A selected theme beyond the fold stays visible while collapsed.
  const pinned = showAll ? [] : rest.filter((x) => selected(x.id));
  const hidden = rest.filter((x) => !pinned.includes(x));

  const card = (th: Theme) => (
    <Card key={th.id} th={th} on={selected(th.id)} tag={th.group === "Custom" ? "Yours" : undefined}
      onPick={() => pick(th)} onHover={() => hover(th)} onLeave={leave} />
  );

  return (
    <div className={s.wrap}>
      <SettingBlock id="themes">
        <div className={s.head}>
          <RubberSegment size="sm" label="Theme tone" value={tone} onChange={(v) => setTone(v)}
            options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
          <span className={s.headHint} />
          <MoreMenu onExport={doExport} onImport={() => { setImporting(true); setMsg(null); }} />
        </div>

        <Collapse open={importing}>
          <div className={s.importRow}>
            <Input value={code} placeholder="Paste a theme code (noir1:…)" aria-label="Theme code" autoFocus
              onChange={(e) => { setCode(e.target.value); setMsg(null); }}
              onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === "Enter" && code.trim()) doImport(); if (e.key === "Escape") setImporting(false); }} />
            <Button size="sm" onClick={doImport} disabled={!code.trim()}>Import</Button>
            <Button size="sm" variant="ghost" onClick={() => { setImporting(false); setCode(""); }}>Cancel</Button>
          </div>
        </Collapse>

        <div className={s.grid} onPointerLeave={leave}>
          {first.map(card)}
          {pinned.map(card)}
        </div>
        {hidden.length > 0 && (
          <>
            <Collapse open={showAll}>
              <div className={cx(s.grid, s.gridMore)} onPointerLeave={leave}>{hidden.map(card)}</div>
            </Collapse>
            <button type="button" className={s.disclosure} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? "Show fewer" : `Show all ${list.length} ${tone} themes`}
            </button>
          </>
        )}
      </SettingBlock>

      <SettingBlock id="theme-system">
        <div className={s.systemRow}>
          <Checkbox label="Follow Windows light / dark" checked={following}
            onChange={(v) => t.setActive(v ? SYSTEM : t.theme.id)} />
          <span className={s.systemLabel} onClick={() => t.setActive(following ? t.theme.id : SYSTEM)}>Follow Windows light / dark</span>
          {following && (
            <span className={s.pair}>
              {t.themes.find((x) => x.id === t.systemPair.light)?.name ?? "Noir Light"}
              <span className={s.pairSep}>/</span>
              {t.themes.find((x) => x.id === t.systemPair.dark)?.name ?? "Noir Dark"}
            </span>
          )}
        </div>
      </SettingBlock>

      <SettingBlock id="custom-themes">
        <Collapse open={!draft}>
          <div className={s.customRow}>
            <Button size="sm" variant="ghost" onClick={startCustomize}>
              <Paintbrush size={14} /> {t.custom.some((x) => x.id === t.theme.id) ? `Edit “${t.theme.name}”` : `Customize “${t.theme.name}”`}
            </Button>
            {msg && <span className={s.msg}>{msg}</span>}
          </div>
        </Collapse>
        <Collapse open={!!draft}>
          {lastDraft.current && (
            <Editor draft={lastDraft.current} setDraft={setDraft} onSave={save} onCancel={closeDraft}
              onDelete={lastDraft.current.editingId ? remove : null} />
          )}
        </Collapse>
      </SettingBlock>
    </div>
  );
}
