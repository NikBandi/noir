/**
 * Todos shell. SKELETON — owned and polished by the Lanes/Board agent.
 * Header: subject switcher (All + subjects + manage), view switch (Lanes/Board/Week/Minimal),
 * tag filter chips + "Tags" toggle, Active | Done tabs. Body: the active view. Right: DetailPanel.
 */
import { useState } from "react";
import { Page } from "../../components/ui";
import { RubberSegment } from "../../components/reactbits";
import { useTaskData } from "./useTaskData";
import type { TodoView } from "./views/types";
import { LanesView } from "./views/LanesView";
import { BoardView } from "./views/BoardView";
import { WeekView } from "./views/WeekView";
import { MinimalView } from "./views/MinimalView";
import { DetailPanel } from "./DetailPanel";
import { DoneView } from "./DoneView";

export function TodosPage() {
  const data = useTaskData();
  const [view, setView] = useState<TodoView>("lanes");
  const [tab, setTab] = useState<"active" | "done">("active");
  const [openId, setOpenId] = useState<string | null>(null);
  const subjectFilter: string | null = null;
  const tasks = data.tasks.filter((t) => t.stage !== "done");
  const props = { data, tasks, showTags: true, onOpen: setOpenId, subjectFilter };
  const View = { lanes: LanesView, board: BoardView, week: WeekView, minimal: MinimalView }[view];
  return (
    <Page title="Todos" actions={
      <RubberSegment value={view} onChange={setView} label="View" options={[
        { value: "lanes", label: "Lanes" }, { value: "board", label: "Board" }, { value: "week", label: "Week" }, { value: "minimal", label: "Minimal" },
      ]} />}>
      <RubberSegment value={tab} onChange={setTab} label="Tab" options={[{ value: "active", label: "Active" }, { value: "done", label: "Done" }]} />
      {tab === "active" ? <View {...props} /> : <DoneView data={data} subjectFilter={subjectFilter} onOpen={setOpenId} />}
      <DetailPanel taskId={openId} data={data} onClose={() => setOpenId(null)} />
    </Page>
  );
}
