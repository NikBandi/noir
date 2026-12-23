/** Shared monochrome primitives. Feature screens build on these + components/reactbits. */
import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { Check } from "lucide-react";
import s from "./ui.module.css";
import { chipStyle } from "../../lib/palette";
import { Moon } from "../moon";

const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(" ");
export { cx };

export function Page({ title, subtitle, actions, children, narrow }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode; /** Cap content at 880px (forms, settings). */ narrow?: boolean }) {
  return (
    <div className={cx(s.page, narrow && s.narrow)}>
      <div className={s.pageInner}>
        <header className={s.pageHeader}>
          <div className={s.pageTitleRow}>
            <h1 className={s.pageTitle}>{title}</h1>
            {subtitle && <span className={s.pageSubtitle}>{subtitle}</span>}
          </div>
          {actions && <div>{actions}</div>}
        </header>
        {children}
      </div>
    </div>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "outline" | "ghost"; size?: "sm" | "md" | "lg" };
export const Button = forwardRef<HTMLButtonElement, BtnProps>(({ variant = "outline", size = "md", className, ...rest }, ref) => (
  <button ref={ref} type="button" className={cx(s.btn, s[size], s[variant], className)} {...rest} />
));

export const IconButton = forwardRef<HTMLButtonElement, BtnProps & { label: string }>(({ label, variant = "ghost", className, ...rest }, ref) => (
  <button ref={ref} type="button" aria-label={label} title={label} className={cx(s.btn, s[variant], s.icon, className)} {...rest} />
));

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...rest }, ref) => (
  <input ref={ref} className={cx(s.input, className)} {...rest} />
));

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...rest }, ref) => (
  <textarea ref={ref} className={cx(s.input, className)} {...rest} />
));

export function Checkbox({ checked, onChange, label, className, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; className?: string; disabled?: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} className={cx(s.checkbox, className)} disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}>
      {checked && <Check strokeWidth={3} />}
    </button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className={s.field}><span className={s.label}>{label}</span>{children}</div>;
}

/** Modal built on native <dialog>. Scales/fades in from 0.96 and plays the same path out before closing. */
export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Keep content rendered during the exit animation.
  const [shown, setShown] = useState(open);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open) {
      delete d.dataset.closing;
      setShown(true);
      if (!d.open) d.showModal();
      return;
    }
    if (!d.open) { setShown(false); return; }
    const done = () => { delete d.dataset.closing; if (d.open) d.close(); setShown(false); };
    const instant = getComputedStyle(d).animationName === "none" || document.documentElement.dataset.motion === "off";
    if (instant) { done(); return; }
    d.dataset.closing = "";
    const t = window.setTimeout(done, 220); // fallback if animationend never fires
    const onEnd = (e: AnimationEvent) => { if (e.target === d) done(); };
    d.addEventListener("animationend", onEnd);
    return () => { window.clearTimeout(t); d.removeEventListener("animationend", onEnd); };
  }, [open]);
  return (
    <dialog ref={ref} className={cx(s.dialog, wide && s.dialogWide)}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClose={() => { if (open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      {(open || shown) && <>
        <div className={s.dialogBody}><h2 className={s.dialogTitle}>{title}</h2>{children}</div>
        {footer && <div className={s.dialogFooter}>{footer}</div>}
      </>}
    </dialog>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className={s.empty}><Moon phase={0.5} size={18} className={s.emptyMoon} /><div className={s.emptyTitle}>{title}</div>{children}</div>;
}

/** Tinted pill for a tag or subject name. `color` is a palette name from lib/palette. */
export function Chip({ color, children, className, onClick, title }: { color?: string | null; children: ReactNode; className?: string; onClick?: () => void; title?: string }) {
  return <span className={cx(s.chip, className)} style={chipStyle(color)} onClick={onClick} title={title}>{children}</span>;
}

/** Small round color marker (subjects). */
export function ColorDot({ color, className }: { color?: string | null; className?: string }) {
  return <span className={cx(s.dot, className)} style={chipStyle(color)} aria-hidden />;
}
