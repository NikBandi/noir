//! SQLite schema. Every syncable row carries id (UUID), created_at, updated_at, deleted_at (epoch ms).
use tauri_plugin_sql::{Migration, MigrationKind};

pub const DB_URL: &str = "sqlite:noir.db";

pub fn migrations() -> Vec<Migration> {
    vec![Migration {
        version: 1,
        description: "initial schema",
        kind: MigrationKind::Up,
        sql: r#"
CREATE TABLE todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  done_at INTEGER,
  due_date TEXT,
  parent_id TEXT,
  sort_order REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_todos_parent ON todos(parent_id);
CREATE INDEX idx_todos_due ON todos(due_date);

CREATE TABLE sounds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE alarms (
  id TEXT PRIMARY KEY,
  time TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  repeat_days TEXT NOT NULL DEFAULT '[]',
  date TEXT,
  sound TEXT NOT NULL DEFAULT 'builtin:noir',
  snooze_min INTEGER NOT NULL DEFAULT 9,
  enabled INTEGER NOT NULL DEFAULT 1,
  todo_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE focus_sessions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  planned_min INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  completed INTEGER NOT NULL DEFAULT 0,
  todo_id TEXT,
  blocker_mode TEXT NOT NULL DEFAULT 'off',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_focus_todo ON focus_sessions(todo_id);
CREATE INDEX idx_focus_started ON focus_sessions(started_at);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'noir',
  calendar_id TEXT,
  remote_id TEXT,
  etag TEXT,
  todo_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_events_start ON events(start_at);

CREATE TABLE blocklist (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  value TEXT NOT NULL,
  grp TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#,
    },
    Migration {
        version: 2,
        description: "subjects, tags, stages, priority, activity, notes",
        kind: MigrationKind::Up,
        sql: r#"
CREATE TABLE subjects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'gray',
  sort_order REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
INSERT INTO subjects (id, name, color, sort_order, created_at, updated_at) VALUES
  ('subj-school', 'School', 'blue', 1, 0, 0),
  ('subj-work', 'Work', 'green', 2, 0, 0),
  ('subj-personal', 'Personal', 'purple', 3, 0, 0);

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'gray',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE todo_tags (
  todo_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (todo_id, tag_id)
);
CREATE INDEX idx_todo_tags_tag ON todo_tags(tag_id);

ALTER TABLE todos ADD COLUMN stage TEXT NOT NULL DEFAULT 'todo';
ALTER TABLE todos ADD COLUMN priority INTEGER NOT NULL DEFAULT 2;
ALTER TABLE todos ADD COLUMN subject_id TEXT;
UPDATE todos SET stage = 'done' WHERE done = 1;
CREATE INDEX idx_todos_subject ON todos(subject_id);

CREATE TABLE todo_activity (
  id TEXT PRIMARY KEY,
  todo_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_activity_todo ON todo_activity(todo_id);

ALTER TABLE events ADD COLUMN subject_id TEXT;

CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  plain_text TEXT NOT NULL DEFAULT '',
  subject_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  todo_id TEXT,
  event_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_notes_subject ON notes(subject_id);
"#,
    },
    Migration {
        version: 3,
        description: "note folders, calendar accounts",
        kind: MigrationKind::Up,
        sql: r#"
CREATE TABLE note_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT,
  sort_order REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
ALTER TABLE notes ADD COLUMN folder_id TEXT;
CREATE INDEX idx_notes_folder ON notes(folder_id);

CREATE TABLE calendar_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE calendars (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'gray',
  visible INTEGER NOT NULL DEFAULT 1,
  is_primary INTEGER NOT NULL DEFAULT 0,
  can_write INTEGER NOT NULL DEFAULT 1,
  sync_token TEXT,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_calendars_account ON calendars(account_id);
CREATE INDEX idx_events_remote ON events(source, remote_id);
"#,
    },
    Migration {
        version: 4,
        description: "focus session active time",
        kind: MigrationKind::Up,
        // Focused time excluding pauses. NULL on rows from before v4 (readers fall back to ended - started).
        sql: "ALTER TABLE focus_sessions ADD COLUMN active_ms INTEGER;",
    },
    Migration {
        version: 5,
        description: "repeating tasks",
        kind: MigrationKind::Up,
        // A repeat is a template; each day it lands on gets an ordinary todo linked by todos.repeat_id.
        sql: r#"
CREATE TABLE todo_repeats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 2,
  subject_id TEXT,
  freq TEXT NOT NULL,
  days TEXT NOT NULL DEFAULT '[]',
  anchor TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
ALTER TABLE todos ADD COLUMN repeat_id TEXT;
CREATE INDEX idx_todos_repeat ON todos(repeat_id, due_date);
"#,
    },
    Migration {
        version: 6,
        description: "repeat copy day",
        kind: MigrationKind::Up,
        // The day a repeat copy was made for. due_date can move (later, or No date), so it can't tell whether a day
        // already has its copy. Existing copies are backfilled from due_date, the best record left.
        sql: r#"
ALTER TABLE todos ADD COLUMN repeat_day TEXT;
UPDATE todos SET repeat_day = due_date WHERE repeat_id IS NOT NULL;
"#,
    },
    Migration {
        version: 7,
        description: "todo time estimates and notes FTS5 search",
        kind: MigrationKind::Up,
        sql: r#"
ALTER TABLE todos ADD COLUMN estimate_min INTEGER;

CREATE VIRTUAL TABLE notes_fts USING fts5(
  note_id UNINDEXED,
  title,
  plain_text,
  tokenize = 'unicode61'
);

INSERT INTO notes_fts (note_id, title, plain_text)
SELECT id, title, plain_text FROM notes WHERE deleted_at IS NULL;

CREATE TRIGGER notes_fts_ai AFTER INSERT ON notes WHEN new.deleted_at IS NULL BEGIN
  INSERT INTO notes_fts (note_id, title, plain_text) VALUES (new.id, new.title, new.plain_text);
END;

CREATE TRIGGER notes_fts_ad AFTER DELETE ON notes BEGIN
  DELETE FROM notes_fts WHERE note_id = old.id;
END;

CREATE TRIGGER notes_fts_au AFTER UPDATE OF title, plain_text, deleted_at ON notes BEGIN
  DELETE FROM notes_fts WHERE note_id = old.id;
  INSERT INTO notes_fts (note_id, title, plain_text)
  SELECT new.id, new.title, new.plain_text WHERE new.deleted_at IS NULL;
END;
"#,
    }]
}
