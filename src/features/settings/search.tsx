/**
 * Settings search: a static index of every individual setting (label + keywords + section) and the
 * <SettingRow> / <SettingBlock> helpers that render a setting only when it matches the active query.
 * The index is the single source of truth, so a section knows whether it has matches without rendering.
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight } from "lucide-react";
import { cx } from "../../components/ui";
import { dur, ease, fade, useReduceMotion } from "../../lib/motion";
import s from "./Settings.module.css";

export type SectionId =
  | "appearance" | "motion" | "editor" | "ui-sounds"
  | "focus" | "sounds" | "blocklist"
  | "accounts"
  | "backups" | "export"
  | "startup" | "updates" | "about";

export interface SectionDef { id: SectionId; title: string; keywords: string }

export const SECTION_GROUPS: { title: string; sections: SectionDef[] }[] = [
  { title: "General", sections: [
    { id: "appearance", title: "Appearance", keywords: "theme look colors sidebar" },
    { id: "motion", title: "Motion", keywords: "animation" },
    { id: "editor", title: "Editor", keywords: "notes typing" },
    { id: "ui-sounds", title: "UI sounds", keywords: "audio sfx" },
  ] },
  { title: "Productivity", sections: [
    { id: "focus", title: "Focus", keywords: "pomodoro timer" },
    { id: "sounds", title: "Alarm sounds", keywords: "alarm audio" },
    { id: "blocklist", title: "Blocklist", keywords: "blocker distraction" },
  ] },
  { title: "Connections", sections: [
    { id: "accounts", title: "Accounts", keywords: "calendar sync" },
  ] },
  { title: "Your data", sections: [
    { id: "backups", title: "Backups", keywords: "backup restore copy safe recover" },
    { id: "export", title: "Export", keywords: "export download markdown csv ics zip" },
  ] },
  { title: "App", sections: [
    { id: "startup", title: "Startup", keywords: "launch background alarms" },
    { id: "updates", title: "Updates", keywords: "version" },
    { id: "about", title: "About", keywords: "noir" },
  ] },
];

export const SECTIONS: Record<SectionId, SectionDef> = Object.fromEntries(
  SECTION_GROUPS.flatMap((g) => g.sections).map((d) => [d.id, d]),
) as Record<SectionId, SectionDef>;

/** Every searchable setting. `id` doubles as a deep-link target (DOM id `setting-<id>`). */
export const SETTINGS_INDEX = {
  "theme-system": { section: "appearance", label: "Follow Windows", keywords: "system theme light dark auto pair" },
  "themes": { section: "appearance", label: "Theme", keywords: "palette color colour dark light noir monkeytype editor" },
  "custom-themes": { section: "appearance", label: "Custom themes", keywords: "customize edit colors export import code share" },
  "sidebar-mode": { section: "appearance", label: "Compact sidebar", keywords: "sidebar navigation nav compact icons icon rail narrow collapse expand auto-hide peek edge panel" },
  "motion-level": { section: "motion", label: "Motion", keywords: "animation reduce reduced off instant spring accessibility" },
  "smooth-caret": { section: "editor", label: "Smooth caret", keywords: "cursor text typing glide" },
  "toolbar-autohide": { section: "editor", label: "Auto-hide formatting bar", keywords: "notes toolbar hide formatting minimal distraction" },
  "caret-smoothness": { section: "editor", label: "Caret smoothness", keywords: "cursor trail floaty subtle" },
  "sfx-enabled": { section: "ui-sounds", label: "UI sounds (lofi)", keywords: "sound effects audio click chime mute" },
  "sfx-volume": { section: "ui-sounds", label: "UI sound volume", keywords: "loudness preview sound" },
  "focus-length": { section: "focus", label: "Focus length", keywords: "pomodoro duration minutes timer work" },
  "short-break": { section: "focus", label: "Short break", keywords: "pomodoro duration minutes rest" },
  "long-break": { section: "focus", label: "Long break", keywords: "pomodoro duration minutes rest" },
  "long-every": { section: "focus", label: "Long break every", keywords: "sessions interval pomodoro" },
  "auto-start": { section: "focus", label: "Auto-start next phase", keywords: "automatic continue break" },
  "focus-fullscreen": { section: "focus", label: "Auto full screen", keywords: "fullscreen immersive lock in zoom resume" },
  "default-blocker": { section: "focus", label: "Default blocker", keywords: "strict soft block mode distraction" },
  "sound-library": { section: "sounds", label: "Sound library", keywords: "alarm ringtone tone import audio custom" },
  "blocker-helper": { section: "blocklist", label: "Blocker helper", keywords: "install admin hosts test website blocking" },
  "block-sites": { section: "blocklist", label: "Websites", keywords: "sites domains block presets social video news" },
  "block-apps": { section: "blocklist", label: "Apps", keywords: "programs exe running block games" },
  "calendar-accounts": { section: "accounts", label: "Calendar accounts", keywords: "google outlook microsoft sync connect sign in default calendar" },
  "start-with-windows": { section: "startup", label: "Start Noir with Windows", keywords: "autostart auto start launch login sign in boot startup minimized tray background alarms ring closed" },
  "backup-auto": { section: "backups", label: "Back up automatically", keywords: "daily backup automatic" },
  "backup-folder": { section: "backups", label: "Backup folder", keywords: "location onedrive drive dropbox cloud" },
  "backup-now": { section: "backups", label: "Back up now", keywords: "backup manual copy" },
  "backup-list": { section: "backups", label: "Restore from a backup", keywords: "restore recover undo" },
  "export-notes": { section: "export", label: "Notes (Markdown)", keywords: "export backup markdown md notes download" },
  "export-tasks": { section: "export", label: "Tasks (CSV)", keywords: "export backup csv excel spreadsheet todos tasks" },
  "export-calendar": { section: "export", label: "Calendar (.ics)", keywords: "export backup ics ical icalendar events calendar" },
  "export-all": { section: "export", label: "Everything (.zip)", keywords: "export backup zip json all data archive" },
  "check-updates": { section: "updates", label: "Check for updates", keywords: "version upgrade install download" },
  "auto-update": { section: "updates", label: "Automatically check for updates", keywords: "auto background" },
  "about": { section: "about", label: "About Noir", keywords: "version info" },
} satisfies Record<string, { section: SectionId; label: string; keywords: string }>;

export type SettingId = keyof typeof SETTINGS_INDEX;

const tokens = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

/** Every query token must appear somewhere in the setting's label, keywords or section. */
export function settingMatches(id: SettingId, query: string): boolean {
  const t = tokens(query);
  if (!t.length) return true;
  const e = SETTINGS_INDEX[id];
  const sec = SECTIONS[e.section];
  const hay = `${e.label} ${e.keywords} ${sec.title} ${sec.keywords}`.toLowerCase();
  return t.every((x) => hay.includes(x));
}

export function sectionMatches(section: SectionId, query: string): boolean {
  return (Object.keys(SETTINGS_INDEX) as SettingId[]).some((id) => SETTINGS_INDEX[id].section === section && settingMatches(id, query));
}

const SearchCtx = createContext("");
export const SettingsSearchProvider = SearchCtx.Provider;
/** The active (trimmed) query, "" when not searching. */
export const useSettingsQuery = () => useContext(SearchCtx);

/** Wrap matched query tokens in <mark>. */
export function Highlight({ text }: { text: string }) {
  const q = useSettingsQuery();
  const t = tokens(q);
  if (!t.length) return <>{text}</>;
  const re = new RegExp(`(${t.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
  return <>{text.split(re).map((part, i) => (i % 2 ? <mark key={i} className={s.mark}>{part}</mark> : part))}</>;
}

/** A labelled setting row (label on the left, control on the right); hidden when it doesn't match the search. */
export function SettingRow({ id, label, children }: { id: SettingId; label?: string; children: ReactNode }) {
  const q = useSettingsQuery();
  return (
    <Collapse open={settingMatches(id, q)} className={s.rowWrap} clip="moving">
      <div className={s.row} id={`setting-${id}`}>
        <div className={s.rowText}>
          <div className={s.rowLabel}><Highlight text={label ?? SETTINGS_INDEX[id].label} /></div>
        </div>
        <div className={s.rowControl}>{children}</div>
      </div>
    </Collapse>
  );
}

/** Free-form setting content (grids, lists, panels) that only filters with the search. */
export function SettingBlock({ id, children }: { id: SettingId; children: ReactNode }) {
  const q = useSettingsQuery();
  return (
    <Collapse open={settingMatches(id, q)} className={s.rowWrap} clip="moving">
      <div id={`setting-${id}`} className={s.block}>{children}</div>
    </Collapse>
  );
}

/**
 * Height reveal: overflow-hidden wrapper, opacity alongside; collapse is faster than expand. Reduced motion → fade.
 * clip="moving" clips only while the height moves (search filtering), so popovers and hover tints inside aren't cut.
 */
export function Collapse({ open, className, clip = "always", children }: {
  open: boolean; className?: string; clip?: "always" | "moving"; children: ReactNode;
}) {
  const reduce = useReduceMotion();
  const [moving, setMoving] = useState(false);
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div className={cx(s.collapse, className)}
          data-clip={clip === "moving" && !moving ? "settled" : undefined}
          onAnimationStart={() => setMoving(true)}
          onAnimationComplete={() => setMoving(false)}
          initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
          animate={reduce ? { opacity: 1 } : { height: "auto", opacity: 1 }}
          exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { height: 0, opacity: 0, transition: { duration: dur.quick, ease: ease.out } }}
          transition={reduce ? fade : { duration: dur.base, ease: ease.out }}>
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** A nested collapsible inside a long section (e.g. "Custom themes", "Apps"). Forced open while searching. */
export function SubGroup({ id, title, summary, defaultOpen = false, children }: {
  id: SettingId; title: string; summary?: ReactNode; defaultOpen?: boolean; children: ReactNode;
}) {
  const q = useSettingsQuery();
  const [open, setOpen] = useState(defaultOpen);
  const shown = open || !!q;
  return (
    <Collapse open={settingMatches(id, q)} className={s.rowWrap} clip="moving">
    <div className={s.sub} id={`setting-${id}`}>
      <button type="button" className={s.subHead} aria-expanded={shown} onClick={() => setOpen(!shown)} disabled={!!q}>
        <ChevronRight size={14} className={cx(s.chev, shown && s.chevOpen)} />
        <span className={s.subTitle}><Highlight text={title} /></span>
        {summary != null && <span className={s.subSummary}>{summary}</span>}
      </button>
      <Collapse open={shown}><div className={s.subBody}>{children}</div></Collapse>
    </div>
    </Collapse>
  );
}
