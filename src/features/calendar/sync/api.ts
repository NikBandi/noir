/**
 * Frontend ↔ Rust contract for calendar accounts (src-tauri/src/oauth.rs). Tokens never cross this
 * boundary: Rust signs in, stores them in Windows Credential Manager and adds them to `calApi` calls.
 */
import { invoke } from "@tauri-apps/api/core";
import type { RemoteProvider } from "./mapping";

export interface ConnectResult { accountId: string; provider: RemoteProvider; email: string; displayName: string }
export interface ApiResponse { status: number; headers: Record<string, string>; body: string }

/** Error codes from Rust (`CmdError`) plus HTTP-level kinds raised by the adapters. */
export type SyncErrorCode =
  | "invalid_input" | "cancelled" | "timeout" | "denied" | "reauth_required" | "not_connected" | "network"
  | "keyring" | "provider" | "forbidden_host" | "io"
  | "http" | "conflict" | "gone" | "forbidden" | "rate_limited" | "server" | "token_expired";

export class SyncError extends Error {
  constructor(public code: SyncErrorCode, message: string, public status?: number) {
    super(message);
    this.name = "SyncError";
  }
  /**
   * Worth retrying later (offline, throttled, provider or sign-in server hiccup, Credential Manager
   * briefly unavailable). Rust reports token-endpoint 5xx / garbage / server_error as "server".
   */
  get transient() {
    return this.code === "network" || this.code === "rate_limited" || this.code === "server" || this.code === "io" || this.code === "keyring";
  }
  /** The account must be reconnected before anything else works. */
  get needsReauth() { return this.code === "reauth_required" || this.code === "not_connected"; }
}

function toSyncError(e: unknown): SyncError {
  if (e instanceof SyncError) return e;
  if (e && typeof e === "object" && "code" in e && "message" in e) {
    const { code, message } = e as { code: string; message: string };
    return new SyncError(code as SyncErrorCode, message);
  }
  return new SyncError("io", e instanceof Error ? e.message : String(e));
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(cmd, args); } catch (e) { throw toSyncError(e); }
}

/**
 * `persist: false` (Noir's built-in credentials): the client id + secret are stored with the new
 * account only, never as the provider-wide secret, so a user's own saved credentials survive.
 */
export const oauthConnect = (provider: RemoteProvider, clientId: string, clientSecret?: string, persist = true) =>
  call<ConnectResult>("oauth_connect", { provider, clientId, clientSecret: clientSecret || null, persistSecret: persist });
export const oauthCancel = () => call<void>("oauth_cancel");
export const oauthDisconnect = (accountId: string, revoke = true) => call<void>("oauth_disconnect", { accountId, revoke });
export const oauthAdopt = (from: string, to: string) => call<void>("oauth_adopt", { from, to });
export const oauthHasAccount = (accountId: string) => call<boolean>("oauth_has_account", { accountId });
export const oauthHasClientSecret = (provider: RemoteProvider) => call<boolean>("oauth_has_client_secret", { provider });
export const oauthClearClientSecret = (provider: RemoteProvider) => call<void>("oauth_clear_client_secret", { provider });
export const openSetupLink = (url: string) => call<void>("oauth_open_link", { url });

/** Authenticated request through Rust. Resolves for every HTTP status; rejects only on transport/auth. */
export const calApi = (accountId: string, method: string, url: string, body?: unknown, headers?: Record<string, string>) =>
  call<ApiResponse>("cal_api", {
    accountId, method, url,
    body: body === undefined ? null : JSON.stringify(body),
    headers: headers ?? null,
  });

/** Map a non-2xx response to a SyncError. */
export function httpError(r: ApiResponse, what: string): SyncError {
  let detail = "";
  try {
    const j = JSON.parse(r.body) as { error?: { message?: string; code?: string } | string; error_description?: string };
    detail = typeof j.error === "string" ? j.error : j.error?.message ?? j.error?.code ?? "";
  } catch { /* not JSON */ }
  const msg = `${what} failed (HTTP ${r.status})${detail ? `: ${detail}` : ""}`;
  const code: SyncErrorCode =
    r.status === 401 ? "reauth_required"
    : r.status === 403 ? (/rate|quota|usageLimits/i.test(r.body) ? "rate_limited" : "forbidden")
    : r.status === 404 ? "gone"
    : r.status === 410 ? "gone"
    : r.status === 412 ? "conflict"
    : r.status === 429 ? "rate_limited"
    : r.status >= 500 ? "server"
    : "http";
  return new SyncError(code, msg, r.status);
}

export function parseJson<T>(r: ApiResponse): T {
  try { return JSON.parse(r.body) as T; } catch { throw new SyncError("provider", `Unexpected response (HTTP ${r.status}).`, r.status); }
}
