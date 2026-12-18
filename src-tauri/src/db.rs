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
    }]
}
