/** Shared monochrome primitives. Feature screens build on these + components/reactbits. */
import { forwardRef, useEffect, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { Check } from "lucide-react";
import s from "./ui.module.css";

const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(" ");
export { cx };

export function Page({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className={s.page}>
      <div className={s.pageInner}>
        <header className={s.pageHeader}>
          <div>
            <h1 className={s.pageTitle}>{title}</h1>
            {subtitle && <p className={s.pageSubtitle}>{subtitle}</p>}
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

export function Checkbox({ checked, onChange, label, className }: { checked: boolean; onChange: (v: boolean) => void; label: string; className?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} className={cx(s.checkbox, className)}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}>
      {checked && <Check strokeWidth={3} />}
    </button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className={s.field}><span className={s.label}>{label}</span>{children}</div>;
}

/** Modal built on native <dialog>. */
export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      {open && <>
        <div className={s.dialogBody}><h2 className={s.dialogTitle}>{title}</h2>{children}</div>
        {footer && <div className={s.dialogFooter}>{footer}</div>}
      </>}
    </dialog>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className={s.empty}><div className={s.emptyTitle}>{title}</div>{children}</div>;
}
