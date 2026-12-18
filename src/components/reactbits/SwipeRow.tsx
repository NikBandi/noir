/** STUB — replaced by the React Bits Swipe Row (monochrome). Keep the props API. */
import type { ReactNode } from "react";

export interface SwipeAction {
  id: string;
  label: string;
  icon?: ReactNode;
  /** "primary" = the full-width action revealed first / committed by a full swipe. */
  onSelect?: () => void;
}

export interface SwipeRowProps {
  children: ReactNode;
  /** First action is the primary one (full swipe commits it). */
  actions: SwipeAction[];
  /** Full swipe past `commitAt` → collapses the row and calls this (Noir: complete the task). */
  onCommit?: () => void;
  /** Label shown while past the commit point, e.g. "Release to complete". */
  commitLabel?: string;
  fullSwipe?: boolean;   // default true
  height?: number;       // default 52
  disabled?: boolean;
  label?: string;        // aria-label
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function SwipeRow({ children, actions, label, className }: SwipeRowProps) {
  return (
    <div className={className} aria-label={label} style={{ display: "flex", alignItems: "center" }}>
      <div style={{ flex: 1 }}>{children}</div>
      {actions.map((a) => <button key={a.id} type="button" onClick={a.onSelect}>{a.label}</button>)}
    </div>
  );
}
