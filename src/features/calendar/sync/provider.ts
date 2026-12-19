/** The interface every calendar provider adapter implements (google.ts, outlook.ts). */
import type { EventFields, RemoteCalendar, RemoteChange, RemoteProvider, StoredToken } from "./mapping";

export interface SyncWindow { from: number; to: number }

export interface PullResult {
  changes: RemoteChange[];
  /** Token for the next incremental pull ("" if the provider gave none: the next pull is full). */
  token: string;
  /** True when this was a full windowed pull (first sync, expired token): the caller reconciles deletions. */
  full: boolean;
  window: SyncWindow;
}

export interface PushResult { remoteId: string; etag: string | null; change: RemoteChange | null }

export interface ProviderAdapter {
  provider: RemoteProvider;
  /** "Google Calendar" / "Outlook", for notices. */
  label: string;
  listCalendars(accountId: string): Promise<RemoteCalendar[]>;
  /** `token` null → full pull of `window`. An expired token silently restarts as a full pull. */
  pullChanges(accountId: string, calendarRemoteId: string, token: StoredToken | null, window: SyncWindow): Promise<PullResult>;
  /** Current remote copy; null if it no longer exists. */
  getEvent(accountId: string, calendarRemoteId: string, remoteId: string): Promise<RemoteChange | null>;
  /**
   * Idempotent with `createId` (see `remoteCreateId`): a retry after a lost response returns the event
   * the first attempt made instead of creating a second one.
   */
  createEvent(accountId: string, calendarRemoteId: string, fields: EventFields, createId: string): Promise<PushResult>;
  /**
   * Send only what changed. Throws SyncError "conflict" when the remote etag differs from `etag`
   * (changed elsewhere) and "gone" when the event was deleted remotely.
   */
  updateEvent(accountId: string, calendarRemoteId: string, remoteId: string, fields: EventFields, etag: string | null): Promise<PushResult>;
  /** Already-deleted counts as success. Throws "conflict" when the remote copy changed since `etag`. */
  deleteEvent(accountId: string, calendarRemoteId: string, remoteId: string, etag: string | null): Promise<void>;
}
