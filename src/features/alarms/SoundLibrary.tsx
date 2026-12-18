/** Manage built-in + custom alarm sounds (preview, import, delete). Rendered in Settings. */
import { useCallback, useEffect, useState } from "react";
import { Pause, Play, Plus, Trash2 } from "lucide-react";
import { Button, IconButton } from "../../components/ui";
import { toast } from "../../app/contextMenu";
import { SOUNDS_CHANGED, deleteSound, importSound, listSounds, restoreSound, type SoundOption } from "./api";
import { usePreview } from "./usePreview";
import s from "./alarms.module.css";

export function SoundLibrary() {
  const [sounds, setSounds] = useState<SoundOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = usePreview();

  const load = useCallback(() => {
    listSounds().then(setSounds).catch((e) => console.error("[alarms] sounds", e));
  }, []);

  useEffect(() => {
    load();
    window.addEventListener(SOUNDS_CHANGED, load);
    return () => window.removeEventListener(SOUNDS_CHANGED, load);
  }, [load]);

  const add = async () => {
    setError(null);
    setBusy(true);
    try {
      await importSound();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (o: SoundOption) => {
    if (!o.id) return;
    if (preview.playing === o.source) preview.stop();
    const id = o.id;
    try {
      const switched = await deleteSound(id);
      toast(`Deleted “${o.name}”`, {
        undo: () => { restoreSound(id, switched).catch((e) => setError(String(e))); },
      });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div>
      <div className={s.libHeader}>
        <span className={s.libTitle}>Alarm sounds</span>
        <Button size="sm" onClick={add} disabled={busy}><Plus size={14} /> Add custom sound…</Button>
      </div>
      <div className={s.library}>
        {sounds.map((o) => {
          const playing = preview.playing === o.source;
          return (
            <div key={o.source} className={s.libRow}>
              <IconButton label={playing ? `Stop ${o.name}` : `Preview ${o.name}`} onClick={() => preview.toggle(o.source)}>
                {playing ? <Pause size={15} /> : <Play size={15} />}
              </IconButton>
              <div className={s.libName}>
                <span>{o.name}</span>
                <span className={s.caption}>{o.builtin ? "Built-in" : "Custom"}</span>
              </div>
              {!o.builtin && (
                <IconButton label={`Delete ${o.name}`} onClick={() => void remove(o)}>
                  <Trash2 size={14} />
                </IconButton>
              )}
            </div>
          );
        })}
      </div>
      {error && <div className={s.error} role="alert">{error}</div>}
    </div>
  );
}
