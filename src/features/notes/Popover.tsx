/** Tiny anchored dropdown: closes on outside click and Escape. */
import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "../../components/ui";
import s from "./notes.module.css";

export function Popover({ open, onClose, trigger, children, align = "left", className }: {
  open: boolean;
  onClose: () => void;
  trigger: ReactNode;
  children: ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [open, onClose]);
  return (
    <div ref={ref} className={s.popWrap}>
      {trigger}
      {open && <div className={cx(s.pop, align === "right" && s.popRight, className)} role="menu">{children}</div>}
    </div>
  );
}
