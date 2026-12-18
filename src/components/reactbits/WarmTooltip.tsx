/** STUB — replaced by the React Bits Warm Tooltip (monochrome). Keep the props API. */
import type { ReactElement, ReactNode } from "react";

export interface WarmTooltipProps {
  content: ReactNode;
  /** Keyboard shortcut hint rendered as a kbd, e.g. "Ctrl+B". */
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  disabled?: boolean;
  /** A single focusable element (button). */
  children: ReactElement;
}

export function WarmTooltip({ content, children }: WarmTooltipProps) {
  return <span title={typeof content === "string" ? content : undefined}>{children}</span>;
}

/** Group: first tooltip waits `delay`, siblings open instantly while warm. */
export function WarmTooltipGroup({ children }: { children: ReactNode; delay?: number; warmWindow?: number }) {
  return <>{children}</>;
}
