# Noir — Product Spec (v0.1)

A black-and-white desktop workspace for planning and focus: **todos, calendar, focus sessions and alarms** in one calm, Notion-like app that runs from the system tray.

---

## 1. Principles

- **Monochrome only.** `#000`, `#fff`, and 2–3 grays. Meaning comes from weight, fill, outline and strike-through, never from color.
- **Quiet by default, loud when it matters.** Alarms and session ends are the only things that interrupt you.
- **Everything is connected.** A todo can live on the calendar, start a focus session, and have its own reminder alarm.
- **Local-first.** Data lives on the laptop; there is no account. The data model is built to be synced to iOS later.

## 2. Platform & stack

| Layer | Choice | Why |
|---|---|---|
| App shell | **Tauri 2** (Rust) | Small native Windows app, runs in the tray, and can build for iOS later |
| UI | **React + TypeScript + Vite** | React Bits components work as they are |
| Styling | Tailwind or CSS variables | Light and dark themes are just the two colors swapped |
| Storage | **SQLite** (via Tauri plugin) | Robust, can be queried, syncs well later |
| Notifications | Windows native toasts | Work when the window is hidden |
| Audio | Played from the Rust side | Alarms still ring when the window is closed |

**Runs in the background:** closing the window sends Noir to the tray, and alarms and timers keep running. There is an optional "Launch at startup" setting.

## 3. Design language

- **Type:** a clean sans for the UI (e.g. Inter) and a mono or serif for big numbers (timer, clocks).
- **Layout:** a sidebar on the left in Notion style, with content on the right and lots of whitespace.
- **Themes:** Light (black on white) and Dark (white on black).
- **Motion:** small and springy, in the spirit of React Bits micro-interactions.
- **Source styles on the calendar:** solid = Noir, outlined = Google, hatched/dotted = Outlook.

### Component map (React Bits)

| Component | Used for |
|---|---|
| **Time Wheel** | Alarm time picker, focus-duration picker, event start/end times |
| **Bell Toggle** | Turning each alarm on or off; reminder toggle on a todo |
| **Hold Button** | Deleting items; ending a Strict focus session early; disconnecting a calendar account |
| **Rubber Segment** | Focus / Short break / Long break; Day / Week / Month; Soft / Strict blocker; filters on the todo list |

## 4. Screens

```
┌──────────────┬─────────────────────────────────────────┐
│ NOIR         │                                         │
│              │                                         │
│ ◻ Today      │            (active screen)              │
│ ◻ Todos      │                                         │
│ ◻ Calendar   │                                         │
│ ◻ Focus      │                                         │
│ ◻ Alarms     │                                         │
│              │                                         │
│ ──────────── │                                         │
│ ⚙ Settings   │                                         │
│ [ Lock in ]  │                                         │
└──────────────┴─────────────────────────────────────────┘
```

### 4.1 Today (home)
- Greeting, date and the time of the next alarm
- **Today's todos:** due today, plus overdue items at the top
- **Today's agenda:** events from all calendars on a timeline
- **Focus stats:** sessions and minutes focused today
- A big **Lock in** button that starts a focus session, optionally on a chosen todo

### 4.2 Todos
A simple checklist that connects to the rest of the app.

**Core**
- Quick add: type and press Enter
- Click the checkbox to **cross it out**: strike-through, the item fades, and it moves to the bottom
- **Subtodos:** nested one level deep (Tab to indent, Shift+Tab to outdent). The parent shows its progress, e.g. `2/5`
- When every subtodo is done, Noir offers to complete the parent
- Drag to reorder
- Delete with a **Hold Button** press; there is also an undo toast
- Filters (Rubber Segment): **All / Today / Upcoming / Done**

**How todos connect to the rest of Noir**
- **Due date:** the todo appears on the calendar and on the Today screen
- **Schedule it:** drag a todo onto the calendar to create a time-block event in Noir, Google or Outlook
- **Reminder:** a Bell Toggle on the todo creates an alarm linked to it
- **Lock in on this:** starts a focus session tied to the todo
- **Focus count:** each todo shows how many pomodoros and minutes were spent on it
- **Notes:** a short plain-text note on each todo

### 4.3 Calendar
- Views (Rubber Segment): **Day / Week / Month**
- Shows **Noir events + Google + Outlook + todos with due dates**, with each source in its own style
- **Create:** click or drag on empty time to make an event, then choose which calendar it goes to (Noir / a Google calendar / an Outlook calendar)
- **Edit:** title, time (Time Wheel), description and location, plus delete. Changes sync back to the event's source calendar
- **Drag to move or resize** events, for every source
- A sidebar lists the connected accounts and their calendars, each with a show/hide toggle

### 4.4 Focus (Lock-in / Pomodoro)
- Mode (Rubber Segment): **Focus / Short break / Long break**
- Default 25 / 5 / 15 minutes, with long breaks every 4 sessions; all of these can be changed (Time Wheel)
- A full-screen **Lock-in view**: a huge monochrome timer, the current todo, and nothing else
- Optionally starts the next phase automatically, with a chime at each transition
- **Blocker** (on/off toggle per session, default chosen in Settings):
  - **Soft:** blocks sites and apps; can be turned off instantly
  - **Strict:** blocks sites and apps; ending early takes a ~5 s **Hold Button** press, and the blocklist is locked during the session
- Each session is logged with its start, end, todo and whether it was finished, which feeds the Today stats and the per-todo counts

### 4.5 Alarms
- A list of alarm cards: big time, label, repeat days, and a **Bell Toggle**
- Create or edit: **Time Wheel**, label, repeat (Once / Daily / Weekdays / custom days), sound, snooze length
- **When an alarm fires:** a window comes to the front and the sound loops, with **Snooze** and **Dismiss** buttons
- **Sounds:**
  - A built-in "Noir" tone plus a few minimal variants
  - **Add custom sound…** opens a picker for mp3/wav/ogg files; the file is copied into the app's data folder
  - Sounds can be previewed in the picker

### 4.6 Settings
- Theme (Light / Dark / System)
- Launch at startup
- Focus defaults (durations, auto-start, default blocker mode)
- **Blocklist:** sites (domains) and apps (`.exe` names), with presets such as "Social" and "Games"
- **Accounts:** connect or disconnect Google and Outlook
- Sound library (manage custom sounds)
- Export / import data (JSON)

## 5. Integrations

### Google Calendar
- OAuth 2.0 (desktop/loopback flow) using the Google Calendar API
- Reads and writes events; incremental sync uses `syncToken`
- ⚠ **Known limitation:** while the Google Cloud app is in "Testing" status, refresh tokens expire after **7 days**, so you'll have to log in again weekly until the app is verified.

### Outlook
- OAuth 2.0 through the Microsoft identity platform, using the Microsoft Graph Calendar API
- Supports personal (outlook.com) and work/school accounts
- Reads and writes events; incremental sync uses delta queries

### Sync behaviour
- Polls every ~5 minutes and when the window gets focus, plus a manual refresh button
- Edits made in Noir are saved locally right away and sent to the provider in the background; if the laptop is offline they wait in a queue
- **Conflicts:** the provider's version wins if it changed since the last sync (checked via etag/changeKey), and Noir shows a small notice
- Tokens are stored in Windows Credential Manager, not in plain files

## 6. Blocker — how it works on Windows

- **Websites:** while a session is active, Noir adds `0.0.0.0 <domain>` lines (plus `www.` variants) to the Windows hosts file, between marker comments, and removes them when the session ends.
  - Needs admin rights: a small helper is approved once at setup.
  - Some browser "secure DNS" settings can get around the hosts file; a companion browser extension is a possible later add-on.
- **Apps:** a background watcher checks running processes and closes any blocklisted `.exe`, then shows a notification saying so.
- **Crash safety:** on every launch Noir removes any leftover lines between its markers in the hosts file, so blocking can never get stuck on.

## 7. Data model (SQLite)

Every row has `id` (UUID), `created_at`, `updated_at` and `deleted_at` (soft delete), so it is ready to sync later.

- **todos:** title, notes, done, done_at, due_date, parent_id, sort_order
- **events:** title, description, location, start, end, all_day, source (`noir`/`google`/`outlook`), calendar_id, remote_id, etag, todo_id?
- **calendar_accounts / calendars:** provider, account email, calendar name, visible, sync_token
- **alarms:** time, label, repeat_days, sound_id, snooze_min, enabled, todo_id?
- **sounds:** name, file_path, builtin
- **focus_sessions:** kind, planned_min, started_at, ended_at, completed, todo_id?, blocker_mode
- **blocklist:** type (`site`/`app`), value, group
- **settings:** key/value pairs

## 8. Build phases

1. **Core:** Tauri shell, tray icon, sidebar, themes, SQLite, Todos (with subtodos), Alarms (Time Wheel, Bell Toggle, sounds, notifications), Today screen
2. **Focus:** pomodoro engine, Lock-in view, session logging, todo links
3. **Blocker:** hosts-file helper, app watcher, Soft/Strict modes, crash recovery
4. **Calendar:** Noir's own calendar first, then Outlook two-way, then Google two-way
5. **Polish:** Ctrl+K command palette, keyboard shortcuts, data export/import, launch at startup
6. **Later:** iOS app + sync

## 9. Known risks

- **Sleep:** if the laptop is asleep, alarms can't ring. Noir will try Windows wake timers, but they depend on system settings, so alarms are reliable only while the laptop is awake.
- **Google's 7-day logins** until the app is verified (see §5).
- **Admin rights** are needed for website blocking.
- **React Bits components** are copied into the repo (not installed as a package) and restyled to be monochrome.
