import { RubberSegment } from "../../components/reactbits";
import { setSidebarMode, useSidebarMode, type SidebarMode } from "../../shell/sidebarMode";

const OPTIONS: { value: SidebarMode; label: string }[] = [
  { value: "expanded", label: "Expanded" },
  { value: "icons", label: "Icons" },
  { value: "hidden", label: "Auto-hide" },
];

/** Expanded: full sidebar. Icons: narrow rail. Auto-hide: slides in from the left edge on demand. */
export function SidebarModeSetting() {
  const mode = useSidebarMode();
  return <RubberSegment label="Sidebar" options={OPTIONS} value={mode} onChange={setSidebarMode} />;
}
