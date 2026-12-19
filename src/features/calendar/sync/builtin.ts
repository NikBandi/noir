/**
 * OAuth credentials shipped with Noir, injected at build time from the git-ignored `.env.local`.
 * Desktop OAuth clients can't keep secrets (Google documents its desktop "secret" as non-confidential);
 * PKCE + the user's own consent are what protect the account.
 */
import type { RemoteProvider } from "./mapping";

export interface BuiltinCreds { clientId: string; secret?: string }

const env = import.meta.env as Record<string, string | undefined>;
const clean = (v: string | undefined) => (v ?? "").trim();

const RAW: Record<RemoteProvider, BuiltinCreds> = {
  google: { clientId: clean(env.VITE_GOOGLE_CLIENT_ID), secret: clean(env.VITE_GOOGLE_CLIENT_SECRET) || undefined },
  outlook: { clientId: clean(env.VITE_OUTLOOK_CLIENT_ID) },
};

export function builtinCreds(p: RemoteProvider): BuiltinCreds | null {
  const c = RAW[p];
  if (!c.clientId) return null;
  if (p === "google" && !c.secret) return null;
  return c;
}
