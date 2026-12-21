/**
 * App-wide shortcut UI: keeps the registry's route current, owns the global shortcuts (Ctrl+K palette, "?" sheet,
 * Ctrl+, settings) and renders the command palette and the keyboard shortcuts sheet.
 */
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { dur, ease, spring, useReduceMotion } from "../lib/motion";
import { cx } from "../components/ui";
import { useNav, type Route } from "./nav";
import { useTheme } from "./theme";
import { useFocus } from "../features/focus/FocusContext";
import { useOpenSettings } from "../features/settings/openSettings";
import { SECTION_GROUPS, SETTINGS_INDEX, type SettingId } from "../features/settings/search";
import {
  comboParts, documentShortcuts, runShortcut, runShortcutWhenReady, setShortcutOverlay, setShortcutRoute,
  shortcutKeys, useShortcut, useShortcutList, type ListedShortcut,
} from "./shortcuts";
import s from "./shortcuts.module.css";

const PAGE_LABEL: Record<Route, string> = {
  today: "Today", todos: "Todos", calendar: "Calendar", notes: "Notes", focus: "Focus", alarms: "Alarms", settings: "Settings",
};

/** Sheet group order; unknown groups follow alphabetically. */
const GROUP_ORDER = ["General", "Navigation", "Sidebar", "Today", "Todos", "Calendar", "Notes", "Focus", "Alarms", "Settings"];

/*
 * Shortcuts handled outside the registry (inside components, or in Today / Focus which aren't migrated yet).
 * Listed so the sheet is complete. Keep in sync with the handlers.
 */
documentShortcuts([
  { id: "sidebar.move", keys: "Alt+ArrowUp Alt+ArrowDown", label: "Move focused sidebar item up / down", group: "Sidebar", scope: "global" },
  { id: "today.lockin", keys: "L", label: "Lock in (or open the running session)", group: "Today", scope: "today" },
  { id: "today.add", keys: "N", label: "Add a task", group: "Today", scope: "today" },
  { id: "today.esc", keys: "Escape", label: "Clear the picked task", group: "Today", scope: "today" },
  { id: "todos.stage", keys: "1 2 3", label: "On a focused card: set stage", group: "Todos", scope: "todos" },
  { id: "todos.move", keys: "[ ]", label: "On a focused card: move stage back / forward", group: "Todos", scope: "todos" },
  { id: "notes.link", keys: "Mod+K", label: "In the editor: insert link", group: "Notes", scope: "notes" },
  { id: "notes.slash", keys: "/", label: "In the editor: block menu", group: "Notes", scope: "notes" },
  { id: "focus.pause", keys: "Space", label: "Pause / resume the session", group: "Focus", scope: "global" },
  { id: "focus.exit", keys: "Escape", label: "Leave the full-screen lock-in view", group: "Focus", scope: "global" },
]);

/* ---------------- fuzzy match ---------------- */

/** Subsequence score: higher is better, -1 is no match. Rewards word starts and consecutive runs. */
function score(query: string, text: string): number {
  if (!query) return 0;
  const q = query.toLowerCase(), t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct * 2 - (t.length - q.length) * 0.1 + (direct === 0 || /\W/.test(t[direct - 1]) ? 200 : 0);
  let ti = 0, sc = 0, run = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    run = at === ti ? run + 1 : 0;
    sc += 10 + run * 5 + (at === 0 || /\W/.test(t[at - 1]) ? 15 : 0) - Math.min(at - ti, 10);
    ti = at + 1;
  }
  return sc;
}

/* ---------------- kbd ---------------- */

export function Keys({ keys, className }: { keys: string; className?: string }) {
  const alts = keys.trim().split(/\s+/);
  return (
    <span className={cx(s.keys, className)}>
      {alts.map((combo, i) => (
        <span key={i} className={s.combo}>
          {i > 0 && <span className={s.or}>/</span>}
          {comboParts(combo).map((p, j) => <kbd key={j} className={s.kbd}>{p}</kbd>)}
        </span>
      ))}
    </span>
  );
}

/* ---------------- overlay shell ---------------- */

function Overlay({ open, onClose, label, wide, children }: { open: boolean; onClose: () => void; label: string; wide?: boolean; children: ReactNode }) {
  const reduce = useReduceMotion();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Pause ordinary shortcuts while open; give focus back on close. Esc closes wherever focus is (the inputs
  // handle it themselves and preventDefault; this catches focus on a button or nowhere).
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    setShortcutOverlay(true);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeRef.current(); } };
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("keydown", esc);
      setShortcutOverlay(false);
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
  }, [open]);
  // Modal: Tab cycles within the panel instead of escaping to the page behind.
  const trapTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>("input, button, [href], [tabindex]:not([tabindex='-1'])")]
      .filter((el) => !el.hasAttribute("disabled"));
    if (!els.length) { e.preventDefault(); return; }
    const i = els.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (i <= 0 ? els.length - 1 : i - 1) : (i < 0 || i === els.length - 1 ? 0 : i + 1);
    e.preventDefault();
    els[next].focus();
  };
  const y = reduce ? 0 : 4;
  return (
    <AnimatePresence>
      {open && (
        <motion.div key="ov" className={s.backdrop} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
          initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: dur.base, ease: ease.out } }}
          exit={{ opacity: 0, transition: { duration: dur.quick, ease: ease.out } }}>
          <motion.div role="dialog" aria-modal="true" aria-label={label} className={cx(s.panel, wide && s.wide)} onKeyDown={trapTab}
            initial={{ opacity: 0, y }} animate={{ opacity: 1, y: 0, transition: { ...spring.snappy, opacity: { duration: dur.base, ease: ease.out } } }}
            exit={{ opacity: 0, y, transition: { duration: dur.quick, ease: ease.out } }}>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ---------------- command palette ---------------- */

interface Command { id: string; label: string; section: string; keywords?: string; keys?: string; run: () => void }

function useCommands(openSheet: () => void): Command[] {
  const nav = useNav();
  const focus = useFocus();
  const theme = useTheme();
  const openSettings = useOpenSettings();
  const list = useShortcutList(); // re-derive hints when registrations change

  return useMemo(() => {
    const k = (id: string) => shortcutKeys(id);
    const newOn = (route: Route, id: string) => () => {
      if (nav.route !== route) nav.go(route);
      runShortcutWhenReady(id);
    };
    const pages: Command[] = (["today", "todos", "calendar", "notes", "focus", "alarms", "settings"] as Route[]).map((r) => ({
      id: `page.${r}`, label: PAGE_LABEL[r], section: "Go to", keywords: "page open go navigate", keys: k(r === "settings" ? "settings.open" : `nav.${r}`),
      run: () => nav.go(r),
    }));
    const actions: Command[] = [
      { id: "focus.start", label: focus.status === "idle" ? "Start focus" : "Open focus session", section: "Actions", keywords: "lock in pomodoro timer",
        run: () => { if (focus.status === "idle") focus.lockIn(); else nav.go("focus"); } },
      { id: "new.todo", label: "New todo", section: "Actions", keywords: "task add create", keys: k("todos.new") ?? "Mod+N", run: newOn("todos", "todos.new") },
      { id: "new.note", label: "New note", section: "Actions", keywords: "write add create", keys: k("notes.new") ?? "Mod+N", run: newOn("notes", "notes.new") },
      { id: "new.event", label: "New event", section: "Actions", keywords: "calendar add create meeting", keys: k("calendar.new") ?? "Mod+N", run: newOn("calendar", "calendar.new") },
      { id: "new.alarm", label: "New alarm", section: "Actions", keywords: "alarm clock add create", keys: k("alarms.new") ?? "Mod+N", run: newOn("alarms", "alarms.new") },
      { id: "theme.toggle", label: theme.resolved === "dark" ? "Switch to light theme" : "Switch to dark theme", section: "Actions", keywords: "toggle theme dark light mode appearance",
        run: () => theme.setPref(theme.resolved === "dark" ? "light" : "dark") },
      { id: "theme.cycle", label: "Next theme", section: "Actions", keywords: "cycle theme palette", keys: k("theme.cycle"), run: () => { runShortcut("theme.cycle"); } },
      { id: "sidebar.toggle", label: "Toggle sidebar", section: "Actions", keywords: "collapse expand rail nav", keys: k("sidebar.toggle"), run: () => { runShortcut("sidebar.toggle"); } },
      { id: "shortcuts.sheet", label: "Keyboard shortcuts", section: "Actions", keywords: "keys help hotkeys", keys: "?", run: openSheet },
    ];
    const settings: Command[] = [
      ...SECTION_GROUPS.flatMap((g) => g.sections).map((d) => ({
        id: `settings.${d.id}`, label: `Settings: ${d.title}`, section: "Settings", keywords: d.keywords, run: () => openSettings(d.id),
      })),
      ...(Object.entries(SETTINGS_INDEX) as [SettingId, { label: string; keywords: string }][]).map(([id, d]) => ({
        id: `setting.${id}`, label: `Settings: ${d.label}`, section: "Settings", keywords: d.keywords, run: () => openSettings(id),
      })),
    ];
    return [...pages, ...actions, ...settings];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, focus.status, focus.lockIn, theme.resolved, theme.setPref, openSettings, openSheet, list]);
}

function CommandPalette({ open, onClose, openSheet }: { open: boolean; onClose: () => void; openSheet: () => void }) {
  const commands = useCommands(openSheet);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { setQuery(""); setIndex(0); } }, [open]);

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return commands.filter((c) => c.section !== "Settings" || !c.id.startsWith("setting."));
    return commands
      .map((c) => ({ c, sc: Math.max(score(q, c.label), score(q, `${c.label} ${c.keywords ?? ""}`) - 40) }))
      .filter((x) => x.sc >= 0)
      .sort((a, b) => b.sc - a.sc)
      .slice(0, 40)
      .map((x) => x.c);
  }, [commands, query]);

  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const exec = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    // Let the palette release focus before the command moves it (new-item inputs, settings search).
    requestAnimationFrame(c.run);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => (results.length ? (i + 1) % results.length : 0)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => (results.length ? (i - 1 + results.length) % results.length : 0)); }
    else if (e.key === "Enter") { e.preventDefault(); exec(results[index]); }
    else if (e.key === "Escape") { e.preventDefault(); onClose(); }
    else if (e.key === "Tab") e.preventDefault();
    else return;
    e.stopPropagation();
  };

  let lastSection = "";
  return (
    <Overlay open={open} onClose={onClose} label="Command palette">
      <input className={s.search} autoFocus value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey}
        placeholder="Type a command or page…" aria-label="Command" role="combobox" aria-expanded="true"
        aria-controls="cmdk-list" aria-activedescendant={results[index] ? `cmdk-${results[index].id}` : undefined}
        spellCheck={false} autoComplete="off" />
      <div ref={listRef} id="cmdk-list" role="listbox" className={s.list}>
        {results.length === 0 && <div className={s.empty}>No matches</div>}
        {results.map((c, i) => {
          const head = !query.trim() && c.section !== lastSection ? c.section : null;
          lastSection = c.section;
          return (
            <div key={c.id}>
              {head && <div className={s.section}>{head}</div>}
              <div id={`cmdk-${c.id}`} role="option" aria-selected={i === index} data-index={i}
                className={cx(s.row, i === index && s.active)}
                onPointerMove={() => { if (i !== index) setIndex(i); }}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => exec(c)}>
                <span className={s.rowLabel}>{c.label}</span>
                {c.keys && <Keys keys={c.keys} />}
              </div>
            </div>
          );
        })}
      </div>
    </Overlay>
  );
}

/* ---------------- shortcuts sheet ---------------- */

function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const all = useShortcutList();
  const [query, setQuery] = useState("");
  useEffect(() => { if (open) setQuery(""); }, [open]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = (x: ListedShortcut) =>
      !q || `${x.label} ${x.group} ${x.keys.split(/\s+/).map((c) => comboParts(c).join("+")).join(" ")}`.toLowerCase().includes(q);
    const map = new Map<string, ListedShortcut[]>();
    for (const x of all) {
      if (!hit(x)) continue;
      const g = map.get(x.group) ?? [];
      g.push(x);
      map.set(x.group, g);
    }
    const rank = (g: string) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? 100 : i; };
    return [...map.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  }, [all, query]);

  return (
    <Overlay open={open} onClose={onClose} label="Keyboard shortcuts" wide>
      <input className={s.search} autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (query) setQuery(""); else onClose(); } }}
        placeholder="Search shortcuts…" aria-label="Search shortcuts" spellCheck={false} autoComplete="off" />
      <div className={cx(s.list, s.sheet)}>
        {groups.length === 0 && <div className={s.empty}>No matches</div>}
        {groups.map(([group, items]) => (
          <section key={group} className={s.group}>
            <h3 className={s.section}>{group}</h3>
            {items.map((x) => (
              <div key={x.id} className={s.sheetRow}>
                <span className={s.rowLabel}>{x.label}</span>
                <Keys keys={x.keys} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </Overlay>
  );
}

/* ---------------- host ---------------- */

export function ShortcutsHost() {
  const nav = useNav();
  const openSettings = useOpenSettings();
  const [palette, setPalette] = useState(false);
  const [sheet, setSheet] = useState(false);
  setShortcutRoute(nav.route); // during render: shortcuts pressed before the next effect already see the new route

  useShortcut({
    id: "palette.open", keys: "Mod+K", label: "Command palette", group: "General", scope: "global", allowInInputs: true, allowInOverlays: true,
    when: () => !sheet && !document.querySelector("dialog[open]"),
    run: () => setPalette((v) => !v),
  });
  useShortcut({
    id: "shortcuts.open", keys: "?", label: "Keyboard shortcuts", group: "General", scope: "global",
    run: () => { setPalette(false); setSheet(true); },
  });
  useShortcut({
    id: "settings.open", keys: "Mod+,", label: "Settings", group: "Navigation", scope: "global", allowInInputs: true,
    run: () => openSettings(),
  });

  const openSheet = useCallback(() => { setPalette(false); setSheet(true); }, []);
  return (
    <>
      <CommandPalette open={palette} onClose={() => setPalette(false)} openSheet={openSheet} />
      <ShortcutsSheet open={sheet} onClose={() => setSheet(false)} />
    </>
  );
}
