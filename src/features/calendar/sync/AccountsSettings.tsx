/**
 * Settings → Accounts: client IDs (+ Google secret), connect / reconnect / disconnect, inline setup
 * steps, and the default calendar for new events.
 */
import { useEffect, useId, useState } from "react";
import { ChevronRight, ExternalLink } from "lucide-react";
import { Button, Input, cx } from "../../../components/ui";
import { getSetting, setSetting } from "../../../lib/settings";
import { SyncError, oauthClearClientSecret, oauthHasClientSecret, openSetupLink } from "./api";
import { CalendarPicker, calendarChoices } from "./CalendarPicker";
import { DEFAULT_CALENDAR_KEY, cancelConnect, clientIdKey, connectAccount, disconnectAccount, syncAccount, type SyncStatus } from "./engine";
import type { RemoteProvider } from "./mapping";
import { builtinCreds } from "./builtin";
import { GOOGLE_STEPS, OUTLOOK_STEPS, type SetupStep } from "./setupSteps";
import { notifyCalendarsChanged, type AccountRow, type CalendarRow } from "./store";
import { fmtAgo, useCalendarAccounts, useSyncStatus, useTicker } from "./useSync";
import a from "./Accounts.module.css";

const INFO: Record<RemoteProvider, { title: string; hint: string; steps: SetupStep[] }> = {
  google: { title: "Google Calendar", hint: "Two-way sync with your Google calendars.", steps: GOOGLE_STEPS },
  outlook: { title: "Outlook", hint: "Outlook.com, Hotmail, and work or school Microsoft 365 accounts.", steps: OUTLOOK_STEPS },
};

const message = (e: unknown) => (e instanceof SyncError || e instanceof Error ? e.message : String(e));

export function AccountsSettings() {
  const data = useCalendarAccounts();
  const st = useSyncStatus();
  useTicker(30_000);
  const choices = calendarChoices(data.accounts, data.calendars);
  const [outlookId, setOutlookId] = useState("");
  const [showOutlook, setShowOutlook] = useState(false);
  useEffect(() => { void getSetting<string>(clientIdKey("outlook"), "").then((v) => setOutlookId(typeof v === "string" ? v : "")).catch(() => {}); }, []);
  const outlookVisible = showOutlook || !!builtinCreds("outlook") || !!outlookId.trim() || data.accounts.some((x) => x.provider === "outlook");
  const providers: RemoteProvider[] = outlookVisible ? ["google", "outlook"] : ["google"];
  return (
    <div className={a.root}>
      {!outlookVisible && (
        <button type="button" className={a.helpToggle} onClick={() => setShowOutlook(true)}>
          <ChevronRight size={14} className={a.chev} /> Add Outlook (needs your own Microsoft app registration)
        </button>
      )}
      {providers.map((p) => (
        <ProviderPanel key={p} provider={p} status={st}
          accounts={data.accounts.filter((x) => x.provider === p)} calendars={data.calendars} />
      ))}
      {choices.length > 1 && (
        <div className={a.defaultRow}>
          <div>
            <div className={a.label}>New events go to</div>
            <div className={a.hint}>The calendar picked by default when you create an event.</div>
          </div>
          <div className={a.defaultPicker}>
            <CalendarPicker choices={choices} value={data.defaultCalendarId} label="Default calendar"
              onChange={(id) => { void setSetting(DEFAULT_CALENDAR_KEY, id).then(notifyCalendarsChanged); }} />
          </div>
        </div>
      )}
    </div>
  );
}

function ProviderPanel({ provider, accounts, calendars, status }: {
  provider: RemoteProvider; accounts: AccountRow[]; calendars: CalendarRow[]; status: SyncStatus;
}) {
  const info = INFO[provider];
  const ids = useId();
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [secretSaved, setSecretSaved] = useState(false);
  const [help, setHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const builtin = builtinCreds(provider);
  const [custom, setCustom] = useState(false);
  const connecting = status.connecting === provider;
  const busyElsewhere = !!status.connecting && !connecting;

  useEffect(() => {
    let alive = true;
    void getSetting<string>(clientIdKey(provider), "").then((v) => {
      if (!alive || typeof v !== "string") return;
      setClientId(v);
      if (builtin && v.trim() && v.trim() !== builtin.clientId) setCustom(true);
    }).catch(() => {});
    if (provider === "google") void oauthHasClientSecret("google").then((v) => { if (alive) setSecretSaved(v); }).catch(() => {});
    return () => { alive = false; };
  }, [provider]);

  const useBuiltin = !!builtin && !custom;
  const needsSecret = !useBuiltin && provider === "google" && !secretSaved && !secret.trim();
  const canConnect = (useBuiltin || !!clientId.trim()) && !needsSecret && !status.connecting;

  const connect = async () => {
    setError(null);
    try {
      // Built-in credentials stay with the new account only; the user's own saved ones are kept.
      if (useBuiltin) { await connectAccount(provider, builtin!.clientId, builtin!.secret, { builtin: true }); return; }
      await connectAccount(provider, clientId, provider === "google" ? secret : undefined);
      if (provider === "google" && secret.trim()) { setSecret(""); setSecretSaved(true); }
    } catch (e) {
      if (e instanceof SyncError && e.code === "cancelled") return;
      setError(message(e));
    }
  };

  return (
    <section className={a.provider} aria-labelledby={`${ids}-t`}>
      <div className={a.head}>
        <div className={a.headText}>
          <div id={`${ids}-t`} className={a.label}>
            <span className={cx(a.swatch, provider === "google" ? a.swGoogle : a.swOutlook)} aria-hidden />
            {info.title}
          </div>
          <div className={a.hint}>{info.hint}</div>
        </div>
        {connecting ? (
          <div className={a.waiting}>
            <span className={a.pulse} aria-hidden />
            <span>Waiting for the browser…</span>
            <Button size="sm" variant="ghost" onClick={() => void cancelConnect()}>Cancel</Button>
          </div>
        ) : (
          <Button size="sm" variant="primary" disabled={!canConnect || busyElsewhere} onClick={() => void connect()}
            title={!clientId.trim() ? "Enter the client ID first" : needsSecret ? "Enter the client secret first" : undefined}>
            {accounts.length ? "Connect another" : "Connect"}
          </Button>
        )}
      </div>

      {builtin && (
        <button type="button" className={a.helpToggle} onClick={() => setCustom((c) => !c)} aria-expanded={custom}>
          <ChevronRight size={14} className={cx(a.chev, custom && a.chevOpen)} /> Use my own credentials (advanced)
        </button>
      )}
      {!useBuiltin && (<>
      <div className={a.fields}>
        <label className={a.field}>
          <span className={a.fieldLabel}>Client ID</span>
          <Input value={clientId} spellCheck={false} autoComplete="off"
            placeholder={provider === "google" ? "1234…apps.googleusercontent.com" : "00000000-0000-0000-0000-000000000000"}
            onChange={(e) => setClientId(e.target.value)}
            onBlur={() => void setSetting(clientIdKey(provider), clientId.trim()).catch(() => {})} />
        </label>
        {provider === "google" && (
          <label className={a.field}>
            <span className={a.fieldLabel}>Client secret</span>
            <div className={a.secretRow}>
              <Input type="password" value={secret} spellCheck={false} autoComplete="off"
                placeholder={secretSaved ? "Saved in Windows Credential Manager" : "GOCSPX-…"}
                onChange={(e) => setSecret(e.target.value)} />
              {secretSaved && !secret && (
                <Button size="sm" variant="ghost" type="button"
                  onClick={() => void oauthClearClientSecret("google").then(() => setSecretSaved(false)).catch(() => {})}>Forget</Button>
              )}
            </div>
          </label>
        )}
      </div>

      <button type="button" className={a.helpToggle} aria-expanded={help} aria-controls={`${ids}-help`} onClick={() => setHelp((h) => !h)}>
        <ChevronRight size={14} className={cx(a.chev, help && a.chevOpen)} /> How do I get these?
      </button>
      {help && (
        <ol id={`${ids}-help`} className={a.steps}>
          {info.steps.map((step, i) => (
            <li key={i}>
              <span>{step.text}</span>
              {step.code && <code className={a.code}>{step.code}</code>}
              {step.link && (
                <button type="button" className={a.link} onClick={() => void openSetupLink(step.link!.url).catch((e) => setError(message(e)))}>
                  {step.link.label} <ExternalLink size={11} />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}

      </>)}

      {error && <p className={a.error} role="alert">{error}</p>}

      {accounts.length > 0 && (
        <ul className={a.accounts}>
          {accounts.map((acc) => (
            <AccountRowView key={acc.id} account={acc} calendars={calendars.filter((c) => c.account_id === acc.id)}
              state={status.accounts[acc.id]} canReconnect={canConnect}
              onReconnect={() => void connect()} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AccountRowView({ account, calendars, state, canReconnect, onReconnect }: {
  account: AccountRow; calendars: CalendarRow[]; state: SyncStatus["accounts"][string] | undefined;
  canReconnect: boolean; onReconnect: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const last = calendars.reduce<number | null>((m, c) => (c.last_synced_at && (!m || c.last_synced_at > m) ? c.last_synced_at : m), null);
  const n = calendars.length;
  const label = account.provider === "google" ? "Google Calendar" : "Outlook";

  return (
    <li className={a.account}>
      <div className={a.accountMain}>
        <div className={a.accountText}>
          <div className={a.email}>{account.email || account.display_name}</div>
          <div className={a.meta}>
            {n} calendar{n === 1 ? "" : "s"} · {state?.syncing ? "Syncing…" : fmtAgo(last)}
          </div>
          {state?.reauth && <div className={a.warn}>Sign-in expired. Reconnect to keep syncing.</div>}
          {!state?.reauth && state?.error && <div className={a.warn} title={state.error}>{state.error.split("\n")[0]}</div>}
        </div>
        {!confirming && (
          <div className={a.actions}>
            {state?.reauth ? (
              <Button size="sm" variant="primary" disabled={!canReconnect} onClick={onReconnect}
                title={canReconnect ? "Sign in again with this account" : "Enter the client ID (and secret) above first"}>Reconnect</Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={state?.syncing} onClick={() => void syncAccount(account.id, true)}>Sync</Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>Disconnect</Button>
          </div>
        )}
      </div>
      {confirming && (
        <div className={a.confirm} role="group" aria-label="Confirm disconnect">
          <span>Remove {account.email || "this account"} from Noir? Its events leave Noir; nothing is deleted in {label}.</span>
          <div className={a.actions}>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={removing}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={removing}
              onClick={() => { setRemoving(true); void disconnectAccount(account.id).finally(() => setRemoving(false)); }}>
              {removing ? "Disconnecting…" : "Disconnect"}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
