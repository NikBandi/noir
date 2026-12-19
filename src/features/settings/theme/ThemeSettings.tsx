import { useState } from "react";
import { Button, Input, cx } from "../../../components/ui";
import { SYSTEM, useTheme } from "../../../app/theme";
import { TOKEN_KEYS, TOKEN_LABELS, exportTheme, importTheme, themeIsDark, type Theme } from "./themes";
import { SettingBlock, SubGroup } from "../search";
import s from "./ThemeSettings.module.css";

const newId = () => "custom-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function Swatch({ th }: { th: Theme }) {
  const c = th.colors;
  return (
    <div className={s.preview} style={{ background: c.bg, borderColor: c.line }} aria-hidden>
      <div className={s.pvSurface} style={{ background: c.surface }}>
        <span className={s.pvLine} style={{ background: c.fg }} />
        <span className={s.pvLine} style={{ background: c.muted, width: "55%" }} />
      </div>
      <span className={s.pvAccent} style={{ background: c.accent }}>
        <span className={s.pvAccentInk} style={{ background: c.accentFg }} />
      </span>
    </div>
  );
}

function Card({ th, on, onPick, label }: { th: Theme; on: boolean; onPick: () => void; label?: string }) {
  return (
    <button type="button" className={cx(s.card, on && s.cardOn)} aria-pressed={on} onClick={onPick} title={th.name}>
      <Swatch th={th} />
      <span className={s.cardName}>{label ?? th.name}</span>
    </button>
  );
}

export function ThemeSettings() {
  const t = useTheme();
  const [editing, setEditing] = useState<Theme | null>(null);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const groups = ["Noir", "Monkeytype", "Editor", "Custom"] as const;
  const lights = t.themes.filter((x) => !themeIsDark(x));
  const darks = t.themes.filter(themeIsDark);
  const isCustomActive = t.custom.some((x) => x.id === t.theme.id) && t.active !== SYSTEM;

  const customize = () => {
    const base = t.theme;
    const copy: Theme = { id: newId(), name: base.name + " (custom)", group: "Custom", colors: { ...base.colors } };
    t.saveCustom(copy);
    t.setActive(copy.id);
    setEditing(copy);
  };
  const update = (next: Theme) => { setEditing(next); t.saveCustom(next); };
  const doImport = () => {
    const th = importTheme(code);
    if (!th) { setMsg("That code isn't a valid Noir theme."); return; }
    const full: Theme = { ...th, id: newId(), group: "Custom" };
    t.saveCustom(full);
    t.setActive(full.id);
    setCode("");
    setMsg(`Imported “${full.name}”.`);
  };
  const doExport = async () => {
    const str = exportTheme(t.theme);
    setCode(str);
    try { await navigator.clipboard.writeText(str); setMsg("Theme code copied to clipboard."); }
    catch { setMsg("Copy the code from the box."); }
  };

  const editTarget = editing && t.custom.find((x) => x.id === editing.id) ? editing : null;

  return (
    <div className={s.wrap}>
      <SettingBlock id="theme-system">
      <div className={s.groupTitle}>System</div>
      <div className={s.grid}>
        <button type="button" className={cx(s.card, t.active === SYSTEM && s.cardOn)} aria-pressed={t.active === SYSTEM} onClick={() => t.setActive(SYSTEM)}>
          <div className={s.systemPv} aria-hidden>
            <Swatch th={t.themes.find((x) => x.id === t.systemPair.light) ?? lights[0]} />
            <Swatch th={t.themes.find((x) => x.id === t.systemPair.dark) ?? darks[0]} />
          </div>
          <span className={s.cardName}>Follow Windows</span>
        </button>
      </div>
      {t.active === SYSTEM && (
        <div className={s.pairRow}>
          <label>Light
            <select className={s.select} value={t.systemPair.light} onChange={(e) => t.setSystemPair({ ...t.systemPair, light: e.target.value })}>
              {lights.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label>Dark
            <select className={s.select} value={t.systemPair.dark} onChange={(e) => t.setSystemPair({ ...t.systemPair, dark: e.target.value })}>
              {darks.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
        </div>
      )}
      </SettingBlock>

      <SettingBlock id="themes">
      {groups.map((g) => {
        const list = t.themes.filter((x) => x.group === g);
        if (!list.length) return null;
        return (
          <div key={g}>
            <div className={s.groupTitle}>{g}</div>
            <div className={s.grid}>
              {list.map((th) => (
                <Card key={th.id} th={th} on={t.active === th.id}
                  onPick={() => { t.setActive(th.id); if (editing && editing.id !== th.id) setEditing(null); }} />
              ))}
            </div>
          </div>
        );
      })}
      </SettingBlock>

      <SubGroup id="custom-themes" title="Custom themes" summary={t.custom.length ? `${t.custom.length} saved` : "Customize, import, export"} defaultOpen={!!editTarget}>
      <div className={s.actions}>
        <Button size="sm" onClick={customize}>Customize “{t.theme.name}”</Button>
        {isCustomActive && !editTarget && (
          <Button size="sm" variant="ghost" onClick={() => setEditing(t.theme)}>Edit</Button>
        )}
        <Button size="sm" variant="ghost" onClick={doExport}>Export</Button>
      </div>

      {editTarget && (
        <div className={s.editor}>
          <div className={s.editorHead}>
            <Input value={editTarget.name} aria-label="Theme name" maxLength={40}
              onChange={(e) => update({ ...editTarget, name: e.target.value })} />
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Done</Button>
            <Button size="sm" variant="ghost" onClick={() => { t.deleteCustom(editTarget.id); setEditing(null); }}>Delete</Button>
          </div>
          <div className={s.tokens}>
            {TOKEN_KEYS.map((k) => (
              <label key={k} className={s.token}>
                <input type="color" className={s.color} value={editTarget.colors[k]}
                  onChange={(e) => update({ ...editTarget, colors: { ...editTarget.colors, [k]: e.target.value } })} />
                <span className={s.tokenLabel}>{TOKEN_LABELS[k]}</span>
                <span className={s.tokenHex}>{editTarget.colors[k]}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className={s.importRow}>
        <Input value={code} placeholder="Paste a theme code (noir1:…)" aria-label="Theme code"
          onChange={(e) => { setCode(e.target.value); setMsg(null); }} />
        <Button size="sm" onClick={doImport} disabled={!code.trim()}>Import</Button>
      </div>
      {msg && <div className={s.msg}>{msg}</div>}
      </SubGroup>
      <div className={s.msg}>Tip: Ctrl+Shift+T cycles themes.</div>
    </div>
  );
}
