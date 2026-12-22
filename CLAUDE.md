# Noir: agent rules

Each rule below is paired with whatever enforces it. Where nothing does, the rule is a judgment call: read it before you touch the area it covers.

| Rule | Enforced by |
|---|---|
| A screen that is fading out shows no scrollbars. WebView2 paints native scrollbars at full opacity even inside a fading layer, so they flash. | `[data-screen-exiting]` in `src/styles/global.css`, set by `ScreenLayer` in `src/App.tsx`. This covers every screen automatically, so don't add per-page fixes. |
| The Todos page shows no scrollbars. Scrolling with the wheel, trackpad or keyboard still works. | `.page *` in `src/features/todos/TodosPage.module.css`. |
| Don't scale whole screens or panels during transitions. Use opacity plus a small translate, because scaling makes text and layout shimmer. | Nothing. Review `ScreenLayer` in `src/App.tsx` and any new page-level motion. |
| Layout animations (`layout`, `layoutId`) start only after a view has settled, not while it mounts. | `useScreenSettled` / `SCREEN_SETTLE_MS` in `src/lib/motion.ts` (used by `CardMotion` in `dnd.tsx`, `CardGrid`, `MinimalView`). New animated lists should use it. |
| For a visual bug the user recorded, find the exact frame and element before you change code. Extract the frames with OpenCV into the scratchpad and diff the region around the bug. | Nothing. This is a judgment call: two fixes shipped against the wrong element because the frames weren't checked first. |
| Caret math uses computed `border*Width`, never `clientLeft`/`clientTop`. WebView2 reports an `<input>`'s `clientLeft` as border + padding. | `measure()` in `src/components/caret/inputCaret.ts`, the only caret-measuring code. |
| Never commit `.env.local` or `*.key`. They hold the Google secret and the updater signing key. | `.gitignore` |

## Where things live

Read this before searching. React + TypeScript front end in `src/`, Rust (Tauri 2) back end in `src-tauri/src/`, all data in one local SQLite file.

| Area | Location |
|---|---|
| App shell, screen transitions, launch intro | `src/App.tsx`, `src/main.tsx` (window show), `src/app/intro.ts` |
| Theme, motion level, shortcuts, nav, context menu and toasts | `src/app/` (`theme.tsx`, `motionLevel.tsx`, `shortcuts.tsx`, `nav.tsx`, `contextMenu.tsx`) |
| Theme palettes | `src/features/settings/theme/themes.ts` |
| Sidebar | `src/shell/Sidebar.tsx` |
| Shared UI (Button, IconButton, Checkbox, Chip) | `src/components/ui/index.tsx` |
| Fancy controls (RubberSegment, HoldButton, SwipeRow, TimeWheel, WarmTooltip) | `src/components/reactbits/` |
| Smooth caret | `src/components/caret/` (`inputCaret.ts` for inputs, `useEditorCaret.ts` for notes) |
| Today screen | `src/features/today/` (`CardGrid.tsx` layout, `TasksCard.tsx`, `Timeline.tsx`, `FocusHero.tsx`, `Side.tsx`, `collapse.tsx` layout menu) |
| Todos data (CRUD, `onTodosChanged`) | `src/features/todos/repo.ts` |
| Todos views and task panel | `src/features/todos/views/`, `TaskCard.tsx`, `DetailPanel.tsx` and its `detail*.tsx` rows |
| Repeating tasks | `src/features/todos/repeatRule.ts` (pure dates), `repeats.ts` (DB), `RepeatHost.tsx` (daily run) |
| Calendar | `src/features/calendar/` (`events.ts` data, `CalendarPage.tsx`, `EventEditor.tsx`, `sync/` Google and Outlook) |
| Notes | `src/features/notes/` (`repo.ts` data, `NoteEditor.tsx` TipTap, `Toolbar.tsx`, `NotebookPane.tsx` list) |
| Focus timer, full screen view, blocker | `src/features/focus/` (`FocusContext.tsx` state, `FocusPage.tsx` incl. `LockInHost`, `blocker.ts`) |
| Alarms | `src/features/alarms/` (`api.ts`, `AlarmsPage.tsx`, `AlarmHost.tsx`), Rust `src-tauri/src/alarms.rs` |
| Settings page and search index | `src/features/settings/SettingsPage.tsx`, `search.tsx` (every row needs an id there) |
| Backups and restore | `src-tauri/src/backup.rs` (snapshot, retention, restore swap at startup), `src/lib/backup.ts`, `src/features/settings/BackupSettings.tsx` |
| Export | `src/features/settings/export/` (Markdown, CSV, ICS, JSON formatters), `src-tauri/src/export.rs` (Rust-side save dialogs and writes) |
| Auto-updates | `src/features/updates/updateService.ts`, `UpdateBanner.tsx` |
| DB access, settings store, dates | `src/lib/db.ts`, `src/lib/settings.ts`, `src/lib/dates.ts` |
| DB schema and migrations | `src-tauri/src/db.rs` (never edit a shipped migration: add a new version) |
| Tray, window, startup, commands | `src-tauri/src/lib.rs`; title bar and window colours in `titlebar.rs` |
| Tests | `tests/*.test.ts`, run with `node --test tests/*.test.ts`; Rust with `cargo test` in `src-tauri/` |
| Local install and release | `npm run install:local`, `npm run release -- patch --notes "..." --publish` (from `main`); docs in `docs/UPDATES.md` |
