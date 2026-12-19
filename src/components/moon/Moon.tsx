/** Noir's mark: a moon whose lit part grows with `phase` (0 new, 0.5 half, 1 full). Lit from the right. */
import s from "./Moon.module.css";

export function Moon({ phase, size = 14, className, label }: { phase: number; size?: number; className?: string; label?: string }) {
  const p = Math.min(1, Math.max(0, phase));
  const r = 7, c = 8;
  const rx = Math.abs(1 - 2 * p) * r;
  // Outer edge top → right → bottom, then the terminator back up: bulging right (crescent) below half, left above.
  const d = `M${c} ${c - r}A${r} ${r} 0 0 1 ${c} ${c + r}A${rx.toFixed(3)} ${r} 0 0 ${p > 0.5 ? 1 : 0} ${c} ${c - r}Z`;
  return (
    <svg className={[s.moon, className].filter(Boolean).join(" ")} width={size} height={size} viewBox="0 0 16 16"
      role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx={c} cy={c} r={r} className={s.rim} />
      {p > 0.001 && <path d={d} className={s.lit} />}
    </svg>
  );
}
