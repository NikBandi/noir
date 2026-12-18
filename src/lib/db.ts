import Database from "@tauri-apps/plugin-sql";

// Schema lives in src-tauri/src/db.rs (migrations run on load).
let dbPromise: Promise<Database> | null = null;
export function db(): Promise<Database> {
  if (!dbPromise) dbPromise = Database.load("sqlite:noir.db");
  return dbPromise;
}

export const now = () => Date.now();
export const newId = () => crypto.randomUUID();

/** SQLite stores booleans as 0/1. */
export const bool = (v: unknown) => v === 1 || v === true;
