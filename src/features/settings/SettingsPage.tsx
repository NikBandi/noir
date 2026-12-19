import { useEffect, useRef, useState, type ReactNode } from "react";
import { setAutoFullscreen, useAutoFullscreen } from "../focus/autoFullscreen";
import { Bell, ChevronRight, Power, Info, Keyboard, Link2, Palette, RefreshCw, Search, ShieldBan, Timer, Type, Volume2, Wind, X, type LucideIcon } from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { Button, Input, Page, cx } from "../../components/ui";
import { RubberSegment, WarmTooltip, WheelPicker } from "../../components/reactbits";
import { SYSTEM, useTheme } from "../../app/theme";
import { useMotionLevel, useReduceMotion } from "../../lib/motion";
import { getSetting, setSetting } from "../../lib/settings";
import { useSfxEnabled, useSfxVolume } from "../../lib/sfx";
import { useCaretSmoothness, useSmoothCaretEnabled } from "../../components/caret";
import { ThemeSettings } from "./theme/ThemeSettings";
import { SoundLibrary } from "../alarms/SoundLibrary";
import { useFocus, type BlockerMode, type FocusPhase } from "../focus/FocusContext";
import { loadBlocklist, refreshBlockerStatus, useBlockerState } from "../focus/blocker";
import { AccountsSettings } from "../calendar/sync/AccountsSettings";
import { useCalendarAccounts } from "../calendar/sync/useSync";
import { AUTO_CHECK_KEY } from "../updates/updateService";
import { SidebarModeSetting } from "./SidebarModeSetting";
import { useSidebarMode } from "../../shell/sidebarMode";
import { MotionSetting } from "./MotionSetting";
import { BlocklistSettings } from "./BlocklistSettings";
import { UpdatesSettings } from "./UpdatesSettings";
import { EditorSetting } from "./EditorSetting";
import { SoundsSetting } from "./SoundsSetting";
import { useAutostart } from "../../lib/autostart";
import {
  Collapse, Highlight, SECTIONS, SECTION_GROUPS, SETTINGS_INDEX, SettingBlock, SettingRow, SettingsSearchProvider,
  sectionMatches, useSettingsQuery, type SectionDef, type SectionId, type SettingId,
} from "./search";
import { SETTINGS_TARGET_EVENT, takeSettingsTarget } from "./openSettings";
import s from "./Settings.module.css";

const BLOCKER_OPTIONS: { value: BlockerMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "soft", label: "Soft" },
  { value: "strict", label: "Strict" },
];
const DURATION_ITEMS: Record<FocusPhase, number[]> = {
  focus: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 75, 90, 120],
  // Breaks pick in 5-minute steps: 5, 10, … 60.
  short: Array.from({ length: 12 }, (_, i) => (i + 1) * 5),
  long: Array.from({ length: 12 }, (_, i) => (i + 1) * 5),
};
const MIN_MINUTES = 1;
const MAX_MINUTES = 180;
const LONG_EVERY_ITEMS = [2, 3, 4, 5, 6, 7, 8];

/** Ensure the current value is selectable even if it was set elsewhere (e.g. the Focus quick-edit). */
const withValue = (items: number[], v: number) => (items.includes(v) ? items : [...items, v].sort((a, b) => a - b));

export function SettingsPage() {
  const f = useFocus();
  const reduce = useReduceMotion();
  const [rawQuery, setRawQuery] = useState("");
  const query = rawQuery.trim();
  const searchRef = useRef<HTMLInputElement>(null);
  const [openSet, setOpenSet] = useState<Set<SectionId>>(new Set());
  const loadedOpen = useRef(false);

  useEffect(() => {
    getSetting<SectionId[]>(OPEN_KEY, []).then((ids) => {
      if (Array.isArray(ids)) setOpenSet((cur) => new Set([...cur, ...ids.filter((x) => x in SECTIONS)]));
    }).catch(() => {}).finally(() => { loadedOpen.current = true; });
  }, []);
  const updateOpen = (fn: (s: Set<SectionId>) => Set<SectionId>) => setOpenSet((cur) => {
    const next = fn(new Set(cur));
    if (loadedOpen.current) void setSetting(OPEN_KEY, [...next]).catch(() => {});
    return next;
  });
  const toggle = (id: SectionId) => updateOpen((s) => { if (s.has(id)) s.delete(id); else s.add(id); return s; });

  // Ctrl+F or "/" focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const editable = !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
      if (((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") || (e.key === "/" && !editable && !e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Deep links (see openSettings.ts).
  useEffect(() => {
    const go = () => {
      const t = takeSettingsTarget();
      if (!t) return;
      const section: SectionId = t in SECTIONS ? (t as SectionId) : SETTINGS_INDEX[t as SettingId].section;
      setRawQuery("");
      updateOpen((s) => s.add(section));
      window.setTimeout(() => {
        const el = document.getElementById(t in SECTIONS ? `section-${t}` : `setting-${t}`) ?? document.getElementById(`section-${section}`);
        el?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      }, reduce ? 0 : 320);
    };
    go();
    window.addEventListener(SETTINGS_TARGET_EVENT, go);
    return () => window.removeEventListener(SETTINGS_TARGET_EVENT, go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduce]);

  const sum = useSummaries();
  const anyMatch = !query || SECTION_GROUPS.some((g) => g.sections.some((d) => sectionMatches(d.id, query)));

  const sectionProps = (id: SectionId) => ({
    def: SECTIONS[id], icon: ICONS[id], summary: sum[id],
    open: query ? true : openSet.has(id), onToggle: () => toggle(id),
  });

  const body: Record<SectionId, ReactNode> = {
    appearance: (
      <>
        <SettingRow id="sidebar-mode" hint="Auto-hide gives content the full window; move the pointer to the left edge (or press Ctrl+\) to peek.">
          <SidebarModeSetting />
        </SettingRow>
        <ThemeSettings />
      </>
    ),
    motion: (
      <SettingRow id="motion-level" hint="Reduced keeps gentle fades; Off makes everything instant."><MotionSetting /></SettingRow>
    ),
    editor: <EditorSetting />,
    "ui-sounds": <SoundsSetting />,
    focus: (
      <>
        {(["focus", "short", "long"] as const).map((p) => (
          <SettingRow key={p} id={p === "focus" ? "focus-length" : p === "short" ? "short-break" : "long-break"}>
            <DurationControl items={DURATION_ITEMS[p]} value={f.durations[p]}
              label={p === "focus" ? "Focus length" : p === "short" ? "Short break length" : "Long break length"}
              onChange={(v) => f.setPhaseMinutes(p, v)} />
          </SettingRow>
        ))}
        <SettingRow id="long-every" hint="Focus sessions before a long break.">
          <WheelPicker items={withValue(LONG_EVERY_ITEMS, f.longEvery)} value={f.longEvery} suffix="sessions" onChange={f.setLongEvery} />
        </SettingRow>
        <SettingRow id="auto-start" hint="Begin the break (or next focus) as soon as a phase ends.">
          <Switch checked={f.autoStart} onChange={f.setAutoStart} label="Auto-start next phase" />
        </SettingRow>
        <SettingRow id="focus-fullscreen" hint="Starting a focus session opens the lock-in view full screen; it closes when the session ends. Esc exits early (not in Strict).">
          <FocusFullscreenSwitch />
        </SettingRow>
        <SettingRow id="default-blocker" hint="Soft can be switched off any time; Strict needs a 3-second hold to end early.">
          <RubberSegment size="sm" label="Default blocker mode" options={BLOCKER_OPTIONS} value={f.blockerDefault} onChange={f.setBlockerDefault} />
        </SettingRow>
      </>
    ),
    sounds: <SettingBlock id="sound-library"><SoundLibrary /></SettingBlock>,
    blocklist: <BlocklistSettings onCountChange={sum.setBlockCount} />,
    accounts: <SettingBlock id="calendar-accounts"><AccountsSettings /></SettingBlock>,
    startup: (
      <SettingRow id="start-with-windows"
        hint="Alarms only ring while Noir is running. Turn this on to have Noir start quietly in the tray when you sign in to Windows, so your alarms are ready without opening it.">
        <Switch checked={!!sum.autostart} onChange={(v) => void sum.setAutostart(v)} label="Start Noir with Windows" />
      </SettingRow>
    ),
    updates: <UpdatesSettings onAutoChange={sum.setAutoCheck} />,
    about: (
      <SettingBlock id="about">
        <div className={s.about}>
          <span className={s.wordmark}>NOIR</span>
          <span className={s.version}>Noir{sum.version ? ` v${sum.version}` : ""}</span>
        </div>
      </SettingBlock>
    ),
  };

  return (
    <Page title="Settings" narrow actions={
      <div className={s.search}>
        <Search size={14} className={s.searchIcon} aria-hidden />
        <Input ref={searchRef} type="search" value={rawQuery} placeholder="Search settings" aria-label="Search settings"
          className={s.searchInput} spellCheck={false}
          onChange={(e) => setRawQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault(); e.stopPropagation();
            if (rawQuery) setRawQuery(""); else e.currentTarget.blur();
          }} />
        {!rawQuery && <kbd className={s.searchKbd} aria-hidden>/</kbd>}
        {rawQuery && (
          <button type="button" className={s.searchClear} aria-label="Clear search" onClick={() => { setRawQuery(""); searchRef.current?.focus(); }}>
            <X size={13} />
          </button>
        )}
      </div>
    }>
      <SettingsSearchProvider value={query}>
        {!anyMatch && (
          <div className={s.noMatch} role="status">
            <span>No settings match “{query}”.</span>
            <Button size="sm" variant="ghost" onClick={() => { setRawQuery(""); searchRef.current?.focus(); }}>Clear search</Button>
          </div>
        )}
        {SECTION_GROUPS.map((g) => {
          const visible = g.sections.filter((d) => !query || sectionMatches(d.id, query));
          if (!visible.length) return null;
          return (
            <div key={g.title} className={s.group}>
              <div className={s.groupTitle}>{g.title}</div>
              <div className={s.groupList}>
                {visible.map((d) => (
                  <AccordionSection key={d.id} {...sectionProps(d.id)}>{body[d.id]}</AccordionSection>
                ))}
              </div>
            </div>
          );
        })}
      </SettingsSearchProvider>
    </Page>
  );
}

const OPEN_KEY = "settings.openSections";

const ICONS: Record<SectionId, LucideIcon> = {
  appearance: Palette, motion: Wind, editor: Type, "ui-sounds": Volume2,
  focus: Timer, sounds: Bell, blocklist: ShieldBan, accounts: Link2, startup: Power, updates: RefreshCw, about: Info,
};

/** One-line "current state" summaries for each collapsed section header. */
function useSummaries() {
  const t = useTheme();
  const { level } = useMotionLevel();
  const sidebarMode = useSidebarMode();
  const caret = useSmoothCaretEnabled();
  const smooth = useCaretSmoothness();
  const sfxOn = useSfxEnabled();
  const sfxVol = useSfxVolume();
  const f = useFocus();
  const cal = useCalendarAccounts();
  const blocker = useBlockerState();
  const [version, setVersion] = useState("");
  const [autoCheck, setAutoCheck] = useState(true);
  const [blockCount, setBlockCount] = useState<number | null>(null);
  const [autostart, setAutostart] = useAutostart();
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
    getSetting<boolean>(AUTO_CHECK_KEY, true).then(setAutoCheck).catch(() => {});
    loadBlocklist().then((x) => setBlockCount(x.length)).catch(() => {});
    refreshBlockerStatus().catch(() => {});
  }, []);

  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  const providers = [...new Set(cal.accounts.map((a) => a.provider))].map(cap);
  const st = blocker.status;
  const summaries: Record<SectionId, string> = {
    appearance: [t.active === SYSTEM ? `Follow Windows · ${t.theme.name}` : t.theme.name, sidebarMode === "hidden" ? "Auto-hide sidebar" : sidebarMode === "icons" ? "Icon sidebar" : null].filter(Boolean).join(" · "),
    motion: cap(level),
    editor: caret ? `Smooth caret · ${cap(smooth)}` : "Smooth caret off",
    "ui-sounds": sfxOn ? `On · ${Math.round(sfxVol * 100)}%` : "Off",
    focus: `${f.durations.focus} / ${f.durations.short} / ${f.durations.long} min`,
    sounds: "Alarm and timer tones",
    blocklist: [
      blockCount === null ? null : `${blockCount} ${blockCount === 1 ? "item" : "items"}`,
      st == null ? null : st.helperInstalled ? "helper ready" : "helper not installed",
    ].filter(Boolean).join(" · ") || "Sites and apps",
    accounts: !cal.loaded ? "" : providers.length ? `${providers.join(" · ")} connected` : "Not connected",
    startup: autostart === null ? "" : autostart ? "Starts with Windows (in the tray)" : "Starts when you open it",
    updates: [version && `v${version}`, `auto-check ${autoCheck ? "on" : "off"}`].filter(Boolean).join(" · "),
    about: version ? `Noir v${version}` : "Noir",
  };
  return { ...summaries, version, setAutoCheck, setBlockCount, autostart, setAutostart };
}

function AccordionSection({ def, icon: Icon, summary, open, onToggle, children }: {
  def: SectionDef; icon: LucideIcon; summary: string; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  const query = useSettingsQuery();
  const bodyId = `section-body-${def.id}`;
  return (
    <section className={cx(s.section, open && s.sectionOpen)} id={`section-${def.id}`}>
      <button type="button" className={s.sectionHead} aria-expanded={open} aria-controls={bodyId}
        onClick={onToggle} disabled={!!query}>
        <span className={s.sectionIcon}><Icon size={16} strokeWidth={1.75} /></span>
        <span className={s.sectionTitle}><Highlight text={def.title} /></span>
        <span className={s.sectionSummary}>{summary}</span>
        <ChevronRight size={15} className={cx(s.chev, open && s.chevOpen)} aria-hidden />
      </button>
      <Collapse open={open}>
        <div className={s.sectionBody} id={bodyId}>{children}</div>
      </Collapse>
    </section>
  );
}

/** Wheel of presets by default; "Type" swaps in a number field (1–180). Typed values join the wheel. */
function DurationControl({ items, value, onChange, label }: { items: number[]; value: number; onChange: (v: number) => void; label: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [extras, setExtras] = useState<number[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const wasTyping = useRef(false);
  useEffect(() => {
    if (typed !== null) inputRef.current?.select();
    else if (wasTyping.current) wrapRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus({ preventScroll: true });
    wasTyping.current = typed !== null;
  }, [typed !== null]);

  const wheelItems = withValue(Array.from(new Set([...items, ...extras])).sort((a, b) => a - b), value);
  const n = typed === null ? NaN : parseInt(typed, 10);
  const valid = Number.isFinite(n) && n >= MIN_MINUTES && n <= MAX_MINUTES;
  const apply = () => {
    if (!valid) return;
    if (!items.includes(n)) setExtras((x) => (x.includes(n) ? x : [...x, n]));
    if (n !== value) onChange(n);
    setTyped(null);
  };

  return (
    <div className={s.duration} ref={wrapRef}>
      {typed !== null ? (
        <form className={s.customForm} onSubmit={(e) => { e.preventDefault(); apply(); }}>
          <Input ref={inputRef} type="text" inputMode="numeric" maxLength={3} autoFocus
            className={s.customInput} value={typed} aria-label={`${label}, minutes (${MIN_MINUTES}–${MAX_MINUTES})`}
            aria-invalid={typed !== "" && !valid ? true : undefined}
            onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 3))}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTyped(null); } }} />
          <span className={s.customUnit}>min</span>
          <Button size="sm" variant="primary" type="submit" disabled={!valid}>Set</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setTyped(null)}>Cancel</Button>
        </form>
      ) : (
        <>
          <WheelPicker items={wheelItems} value={value} suffix="min" label={label} onChange={onChange} />
          <WarmTooltip content="Type a custom time">
            <button type="button" className={s.typeBtn} onClick={() => setTyped(String(value))} aria-label={`${label}: type a custom time`}>
              <Keyboard size={13} /> Type
            </button>
          </WarmTooltip>
        </>
      )}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      className={cx(s.switch, checked && s.switchOn)} onClick={() => onChange(!checked)}>
      <span className={s.knob} />
    </button>
  );
}

function FocusFullscreenSwitch() {
  const on = useAutoFullscreen();
  return <Switch checked={on} onChange={setAutoFullscreen} label="Full screen during focus" />;
}
