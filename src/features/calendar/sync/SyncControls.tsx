/** Calendar header: "Sync now" with a spinner and "Synced 2m ago". Hidden until an account is connected. */
import { AlertCircle, RefreshCw } from "lucide-react";
import { cx } from "../../../components/ui";
import { syncNow } from "./engine";
import { fmtAgo, useSyncStatus, useTicker } from "./useSync";
import s from "../Calendar.module.css";

export function SyncControls({ hasAccounts }: { hasAccounts: boolean }) {
  const st = useSyncStatus();
  useTicker(30_000);
  if (!hasAccounts) return null;
  const states = Object.values(st.accounts);
  const reauth = states.some((a) => a.reauth);
  const error = states.find((a) => a.error)?.error ?? null;
  const label = st.syncing ? "Syncing…" : reauth ? "Reconnect needed" : fmtAgo(st.lastSyncAt);
  const title = [
    reauth ? "An account's sign-in expired. Reconnect it in Settings → Accounts." : error,
    st.pending ? `${st.pending} change${st.pending === 1 ? "" : "s"} waiting to sync` : null,
    "Sync now",
  ].filter(Boolean).join("\n");
  return (
    <button type="button" className={cx(s.syncBtn, (reauth || error) && s.syncWarn)} onClick={() => void syncNow()}
      disabled={st.syncing} title={title} aria-label={`${label}. Sync now`}>
      {reauth || (error && !st.syncing) ? <AlertCircle size={14} /> : <RefreshCw size={14} className={cx(st.syncing && s.spin)} />}
      <span>{label}</span>
      {st.pending > 0 && !st.syncing && <span className={s.syncPending}>{st.pending}</span>}
    </button>
  );
}
