import { useState } from "react";
import { Button } from "../../../components/ui";
import { SettingRow } from "../search";
import s from "../Settings.module.css";
import { calendarIcs, everythingFiles, notesFiles, saveExportFile, saveExportFolder, saveExportZip, tasksCsv } from "./load";

type Kind = "notes" | "tasks" | "calendar" | "all";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Runs one export. Resolves to the result line, or null when the user cancelled the dialog. */
async function run(kind: Kind): Promise<string | null> {
  switch (kind) {
    case "notes": {
      const files = await notesFiles();
      if (!(await saveExportFolder(files))) return null;
      return `Exported ${plural(files.length, "note")}`;
    }
    case "tasks": {
      const { csv, count } = await tasksCsv();
      if (!(await saveExportFile("csv", "tasks.csv", csv))) return null;
      return `Exported ${plural(count, "task")}`;
    }
    case "calendar": {
      const { ics, count } = await calendarIcs();
      if (!(await saveExportFile("ics", "calendar.ics", ics))) return null;
      return `Exported ${plural(count, "event")}`;
    }
    case "all": {
      if (!(await saveExportZip("noir-export.zip", await everythingFiles()))) return null;
      return "Exported everything";
    }
  }
}

function ExportRow({ id, kind, label }: { id: "export-notes" | "export-tasks" | "export-calendar" | "export-all"; kind: Kind; label: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; error?: boolean } | null>(null);
  const go = async () => {
    setBusy(true);
    setResult(null);
    try {
      const text = await run(kind);
      if (text) setResult({ text });
    } catch (e) {
      setResult({ text: `Couldn't export: ${e instanceof Error ? e.message : String(e)}`, error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow id={id}>
      {result && (
        <span className={s.rowHint} role={result.error ? "alert" : "status"} style={{ marginRight: "var(--space-3)" }}>{result.text}</span>
      )}
      <Button size="sm" onClick={go} disabled={busy}>{busy ? "Exporting…" : label}</Button>
    </SettingRow>
  );
}

/** Settings > Export: notes as Markdown, tasks as CSV, events as .ics, or everything in one .zip. */
export function ExportSettings() {
  return (
    <>
      <ExportRow id="export-notes" kind="notes" label="Notes (Markdown)" />
      <ExportRow id="export-tasks" kind="tasks" label="Tasks (CSV)" />
      <ExportRow id="export-calendar" kind="calendar" label="Calendar (.ics)" />
      <ExportRow id="export-all" kind="all" label="Everything (.zip)" />
    </>
  );
}
