import { db } from "./db";

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const rows = await (await db()).select<{ value: string }[]>("SELECT value FROM settings WHERE key = $1", [key]);
  if (!rows.length) return fallback;
  try { return JSON.parse(rows[0].value) as T; } catch { return fallback; }
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  await (await db()).execute(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, JSON.stringify(value)],
  );
}
