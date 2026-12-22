# noir

**A quiet desktop workspace for your day.** Todos, calendar, notes, focus sessions and alarms in one calm app,
so you can plan the day and get into the work without juggling five tools.

Noir runs on your own computer. There is no account, no subscription and no server: your data stays in a local
database on your PC. It sits in the system tray, so alarms and timers keep running when the window is closed.

[**Download the latest version →**](https://github.com/NikBandi/noir/releases/latest)

---

## What's inside

| | |
|---|---|
| **Today** | Your home screen: today's tasks, overdue items, the day's timeline of events and a one-click way to start focusing. You arrange the columns. |
| **Todos** | Tasks with subtasks, tags, subjects, due dates and reminders. View them as a list, a board, lanes or a week. Drag to reorder. |
| **Calendar** | Day, week and month views. Make events in Noir, or connect **Google Calendar** and **Outlook** to see and edit everything in one place. |
| **Notes** | A clean editor with folders, pinning, slash commands (`/`), callouts, Markdown shortcuts, spell check and a trash you can restore from. |
| **Focus** | A Pomodoro-style timer with focus, short and long breaks. Pick the task you're working on, go full screen, and optionally block distracting sites and apps (Soft or Strict). |
| **Alarms** | Real alarms with their own tones. They ring even when the window is closed, and Noir tells you if one was missed while your PC was off. |

Plus: 30+ themes (light and dark, including **Raven**, a pure jet-black theme), your own custom themes, keyboard
shortcuts for almost everything, adjustable motion, and automatic updates.

## Who it's for

- **Students** juggling classes, assignments and exam prep: tag tasks by subject, keep notes per subject, and
  run focus sessions against the assignment that's due.
- **Remote workers and freelancers** who want their calendar, task list and deep-work timer side by side
  instead of across three browser tabs.
- **Anyone who gets distracted easily.** Strict focus mode blocks the sites and apps you choose, and ending the
  session early takes a deliberate 3-second hold.
- **People who want their data offline.** Everything is stored on your machine. Calendar sync is optional and
  talks to Google or Microsoft directly from your PC.

## A typical day with Noir

1. Open **Today** in the morning. Your events, what's due and what's overdue are on one screen.
2. Pick a task and hit **Focus**. Noir hides the noise, blocks what you told it to, and counts down.
3. Jot something down in **Notes** between sessions, or link a note to a todo or event.
4. Set an **alarm** for the thing you can't forget. It rings even if Noir's window is closed.

---

## Installation

Noir runs on **Windows 10 and 11** (64-bit) and, in beta, on **macOS** (Apple Silicon and Intel).

### Windows

1. Go to the [latest release](https://github.com/NikBandi/noir/releases/latest).
2. Download `Noir_x.y.z_x64-setup.exe`.
3. Run it. Noir installs for your user account only, so no administrator rights are needed.
4. Windows SmartScreen may warn about an unrecognised app because the installer isn't signed with a paid
   code-signing certificate yet. Click **More info → Run anyway**.

### macOS (beta)

1. Go to the [latest release](https://github.com/NikBandi/noir/releases/latest).
2. Download `Noir_x.y.z_universal.dmg`. One file works on both Apple Silicon and Intel Macs.
3. Open it and drag **Noir** into **Applications**.
4. The first time you open Noir, macOS blocks it with "Noir can't be opened because Apple cannot check it for
   malicious software". This is because Noir isn't notarized with a paid Apple developer account. Click **Done**,
   then open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Noir, and
   confirm. On macOS 14 and earlier you can instead right-click Noir in Applications and choose **Open**.
   You only need to do this once.
5. The first time you turn on the website and app blocker, macOS asks for your Mac password. Noir needs it once
   to install the small helper that edits the blocked-sites section of `/etc/hosts`.

### Updates

Noir updates itself. About 10 seconds after it starts, and every 6 hours after that, it checks GitHub for a new
version. When one is available, a small notice offers **Update & restart**. You can turn automatic checks off,
or check by hand, in **Settings → Updates**.

### Uninstalling

Use **Settings → Apps → Installed apps → Noir → Uninstall** in Windows. On macOS, drag Noir from Applications to
the Trash. Your data stays in your user folder,
so a later reinstall picks up where you left off.

---

## Connecting Google Calendar or Outlook

Calendar sync is optional. Because Noir has no server, you register a free OAuth app with Google or Microsoft
once and paste its ID into **Settings → Accounts**. It takes about 10 minutes per provider. Sign-in happens in
your normal browser, and tokens are kept in Windows Credential Manager, never in files.

Step-by-step instructions are in [docs/CALENDAR_SETUP.md](docs/CALENDAR_SETUP.md).

## Keyboard shortcuts

Press **`?`** anywhere in Noir to see every shortcut, or **`Ctrl + K`** to open the command palette. A few to start with:

| Shortcut | Action |
|---|---|
| `Ctrl + 1` … `Ctrl + 6` | Jump to Today, Todos, Calendar, Notes, Focus, Alarms |
| `Ctrl + K` | Command palette: search and run any action |
| `Ctrl + N` | New todo or note on those screens |
| `Ctrl + \` | Show or hide the sidebar |
| `/` | Insert a block in a note |

---

## Help and support

- **Found a bug or have an idea?** [Open an issue](https://github.com/NikBandi/noir/issues/new). Include what
  you did, what you expected and what happened instead. A screenshot or short screen recording helps a lot.
- **Your version** is shown in **Settings → About**. Please include it in bug reports.
- **Calendar won't connect?** Walk through [docs/CALENDAR_SETUP.md](docs/CALENDAR_SETUP.md) first; most
  problems are a redirect URL or a missing scope.
- **An update failed?** Download the newest installer from the
  [releases page](https://github.com/NikBandi/noir/releases/latest) and run it over your current copy. Your data
  is kept.

## Privacy

- No account, no analytics, no tracking.
- Your todos, notes, events and settings live in a local SQLite database on your PC.
- Network access is limited to update checks (GitHub) and, only if you connect them, Google or Microsoft calendars.

---

## For developers

Noir is built with [Tauri 2](https://tauri.app) (Rust), React, TypeScript and Vite, with SQLite for storage.

**Requirements:** Node.js 20+, the Rust toolchain, and the
[Tauri prerequisites for Windows](https://tauri.app/start/prerequisites/) (WebView2 and the MSVC build tools).

```sh
git clone https://github.com/NikBandi/noir.git
cd noir
npm install
npm run tauri dev       # run the app with hot reload
npm run build           # type-check and build the front end
npm run tauri build     # build the Windows installer
```

Releases and the update pipeline are described in [docs/UPDATES.md](docs/UPDATES.md). Contributor rules for this
codebase are in [CLAUDE.md](CLAUDE.md).

Contributions are welcome: open an issue to discuss a change before sending a pull request.
