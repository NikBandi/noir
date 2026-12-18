/** React bindings for the sync engine and the accounts / calendars tables. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getSetting } from "../../../lib/settings";
import { DEFAULT_CALENDAR_KEY, NOIR_CALENDAR, getSyncStatus, onSyncStatus, type SyncStatus } from "./engine";
import { listAccounts, listCalendars, onCalendarsChanged, type AccountRow, type CalendarRow } from "./store";

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(onSyncStatus, getSyncStatus);
}

export interface CalendarAccounts {
  accounts: AccountRow[];
  calendars: CalendarRow[];
  calendarById: Record<string, CalendarRow>;
  accountById: Record<string, AccountRow>;
  /** `calendar.defaultCalendar`, already validated ("noir" if it no longer points to a writable calendar). */
  defaultCalendarId: string;
  loaded: boolean;
}

export function useCalendarAccounts(): CalendarAccounts {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [calendars, setCalendars] = useState<CalendarRow[]>([]);
  const [def, setDef] = useState<string>(NOIR_CALENDAR);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [a, c, d] = await Promise.all([listAccounts(), listCalendars(), getSetting<string>(DEFAULT_CALENDAR_KEY, NOIR_CALENDAR)]);
        if (!alive) return;
        setAccounts(a);
        setCalendars(c);
        setDef(typeof d === "string" ? d : NOIR_CALENDAR);
        setLoaded(true);
      } catch { /* db not ready */ }
    };
    void load();
    return onCalendarsChanged(() => void load());
  }, []);
  return useMemo(() => {
    const calendarById = Object.fromEntries(calendars.map((c) => [c.id, c]));
    const accountById = Object.fromEntries(accounts.map((a) => [a.id, a]));
    const d = calendarById[def];
    return {
      accounts, calendars, calendarById, accountById, loaded,
      defaultCalendarId: d && d.can_write ? def : NOIR_CALENDAR,
    };
  }, [accounts, calendars, def, loaded]);
}

/** Re-render every `ms` (for "Synced 2m ago"). */
export function useTicker(ms = 30_000): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setN((x) => x + 1), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return n;
}

export function fmtAgo(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return "Not synced yet";
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 45) return "Synced just now";
  const m = Math.round(s / 60);
  if (m < 60) return `Synced ${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `Synced ${h}h ago`;
  return `Synced ${Math.round(h / 24)}d ago`;
}

export const PROVIDER_LABEL = { google: "Google", outlook: "Outlook" } as const;
