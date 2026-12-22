import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Lock, Plus, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { Button, Input, cx } from "../../components/ui";
import { useFocus } from "../focus/FocusContext";
import {
  addBlockItems, blockerInstallHelper, blockerUninstallHelper, listRunningApps, loadBlocklist, normalizeApp, normalizeSite,
  refreshBlockerStatus, removeBlockItem, testSiteBlocking, useBlockerState, type BlockItem, type BlockKind,
} from "../focus/blocker";
import { APP_PLACEHOLDER, GAME_APPS, IS_MAC } from "../focus/appNames";
import { SettingBlock, SubGroup } from "./search";
import s from "./BlocklistSettings.module.css";

const PRESETS: { id: string; label: string; sites: string[]; apps?: string[] }[] = [
  { id: "social", label: "Social", sites: ["facebook.com", "instagram.com", "x.com", "twitter.com", "tiktok.com", "reddit.com", "snapchat.com", "linkedin.com", "threads.net", "pinterest.com"] },
  { id: "video", label: "Video", sites: ["youtube.com", "netflix.com", "twitch.tv", "primevideo.com", "disneyplus.com", "hulu.com", "vimeo.com"] },
  { id: "games", label: "Games", sites: ["store.steampowered.com", "steamcommunity.com", "epicgames.com", "roblox.com", "chess.com", "miniclip.com"],
    apps: GAME_APPS },
  { id: "news", label: "News", sites: ["news.ycombinator.com", "cnn.com", "bbc.com", "nytimes.com", "theguardian.com", "foxnews.com", "news.google.com"] },
];

export function BlocklistSettings({ onCountChange }: { onCountChange?: (n: number) => void } = {}) {
  const f = useFocus();
  const blocker = useBlockerState();
  const locked = f.locked;
  const [items, setItems] = useState<BlockItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const reload = () => loadBlocklist().then((x) => { setItems(x); onCountChange?.(x.length); }).catch((e) => setError(String(e)));
  useEffect(() => { reload(); refreshBlockerStatus().catch((e) => setError(String(e))); }, []);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); reload(); }
  };

  const status = blocker.status;
  const sessionOn = blocker.mode !== "off";
  const sites = items.filter((i) => i.type === "site");
  const apps = items.filter((i) => i.type === "app");

  const install = () => run("install", async () => {
    await blockerInstallHelper();
    await refreshBlockerStatus();
    setNote("Blocker helper installed. Websites can now be blocked without prompts.");
  });

  const uninstall = () => run("uninstall", async () => {
    await blockerUninstallHelper();
    await refreshBlockerStatus();
    setNote("Blocker helper removed. Websites are no longer blocked.");
  });

  const test = () => run("test", async () => {
    const { ok, warning } = await testSiteBlocking();
    setNote(ok ? "Test passed: example.com was blocked and then unblocked." : `Test failed${warning ? `: ${warning}` : "."}`);
  });

  return (
    <div className={s.wrap}>
      {/* helper status */}
      <SettingBlock id="blocker-helper">
      <div className={cx(s.helper, status && !status.helperInstalled && s.helperWarn)}>
        {status?.helperInstalled ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
        <div className={s.helperText}>
          {status == null ? "Checking blocker helper…" : status.helperInstalled ? (
            <>Website blocking is ready.</>
          ) : (
            <>Websites can't be blocked yet — the blocker helper isn't installed. Apps are still blocked.
              {IS_MAC && status.helperBundled && <span className={s.muted}> Installing asks for your Mac password once.</span>}
              {!status.helperBundled && <span className={s.muted}> (Not available in this build.)</span>}
              {status.helperBundled && !status.adminCapable && (
                <span className={s.muted}> Website blocking needs a Windows administrator account.</span>
              )}</>
          )}
        </div>
        {status && !status.helperInstalled && status.helperBundled && status.adminCapable && (
          <Button size="sm" onClick={install} disabled={busy !== null}>{busy === "install" ? (IS_MAC ? "Waiting for your password…" : "Waiting for approval…") : "Install blocker helper"}</Button>
        )}
        {IS_MAC && status?.helperInstalled && (
          <Button size="sm" variant="ghost" onClick={uninstall} disabled={busy !== null || sessionOn} title={sessionOn ? "Unavailable during a session" : undefined}>
            {busy === "uninstall" ? "Waiting for your password…" : "Remove"}
          </Button>
        )}
        {status?.helperInstalled && (
          <Button size="sm" variant="ghost" onClick={test} disabled={busy !== null || sessionOn} title={sessionOn ? "Unavailable during a session" : undefined}>
            {busy === "test" ? "Testing…" : "Test"}
          </Button>
        )}
      </div>
      </SettingBlock>

      {sessionOn && (
        <div className={s.active} role="status">
          <span className={s.dot} /> Blocking active ({blocker.mode}) — {status?.sitesActive.length ?? 0} sites, {status?.appsActive.length ?? 0} apps
          {locked && <span className={s.lockNote}><Lock size={11} /> Locked until the session ends</span>}
        </div>
      )}
      {note && <p className={s.note}>{note}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {!error && blocker.problem && <p className={s.error} role="alert">{blocker.problem}</p>}

      <fieldset className={s.lists} disabled={locked} inert={locked}>
        <SubGroup id="block-sites" title="Websites" summary={sites.length} defaultOpen>
        <ListEditor kind="site" title="Websites" placeholder="example.com" items={sites} onError={setError}
          onAdd={(v) => run("add", () => addBlockItems("site", [v]))} onRemove={(id) => run("rm", () => removeBlockItem(id))}>
          <div className={s.presets}>
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className={s.preset} disabled={busy !== null}
                onClick={() => run("preset", async () => {
                  await addBlockItems("site", p.sites, p.id);
                  if (p.apps) await addBlockItems("app", p.apps, p.id);
                })}>
                <Plus size={12} /> {p.label}
              </button>
            ))}
          </div>
        </ListEditor>
        </SubGroup>

        <SubGroup id="block-apps" title="Apps" summary={apps.length}>
        <ListEditor kind="app" title="Apps" placeholder={APP_PLACEHOLDER} items={apps} onError={setError}
          onAdd={(v) => run("add", () => addBlockItems("app", [v]))} onRemove={(id) => run("rm", () => removeBlockItem(id))}>
          <RunningAppsPicker existing={apps.map((a) => a.value)} onPick={(v) => run("add", () => addBlockItems("app", [v]))} />
        </ListEditor>
        </SubGroup>
      </fieldset>
    </div>
  );
}

function ListEditor({ kind, title, placeholder, items, onAdd, onRemove, onError, children }: {
  kind: BlockKind; title: string; placeholder: string; items: BlockItem[];
  onAdd: (v: string) => void; onRemove: (id: string) => void; onError: (e: string | null) => void; children?: ReactNode;
}) {
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    const v = kind === "site" ? normalizeSite(text) : normalizeApp(text);
    if (!v) { onError(kind === "site" ? `"${text}" isn't a valid domain.` : `"${text}" isn't a valid app name.`); return; }
    onError(null);
    onAdd(v);
    setText("");
  };
  return (
    <section className={s.list}>
      <header className={s.listHead}><span className={s.listTitle}>{title}</span><span className={s.count}>{items.length}</span></header>
      <form className={s.addRow} onSubmit={submit}>
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={`Add ${kind}`} spellCheck={false} />
        <Button size="sm" type="submit">Add</Button>
      </form>
      {children}
      {items.length === 0 ? <p className={s.empty}>Nothing blocked</p> : (
        <ul className={s.chips}>
          {items.map((i) => (
            <li key={i.id} className={s.chip}>
              <span className={s.chipText}>{i.value}</span>
              <button type="button" className={s.chipX} aria-label={`Remove ${i.value}`} onClick={() => onRemove(i.id)}><X size={12} /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RunningAppsPicker({ existing, onPick }: { existing: string[]; onPick: (v: string) => void }) {
  const [apps, setApps] = useState<string[] | null>(null);
  const load = () => listRunningApps().then(setApps).catch(() => setApps([]));
  if (apps === null) {
    return <button type="button" className={s.preset} onClick={load}><Plus size={12} /> From running apps…</button>;
  }
  const choices = apps.filter((a) => !existing.includes(a));
  return (
    <select className={s.select} aria-label="Running apps" value="" onChange={(e) => { if (e.target.value) onPick(e.target.value); }} onFocus={load}>
      <option value="">{choices.length ? "Pick a running app…" : "No other running apps"}</option>
      {choices.map((a) => <option key={a} value={a}>{a}</option>)}
    </select>
  );
}
