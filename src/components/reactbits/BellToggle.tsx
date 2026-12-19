/**
 * React Bits "Bell Toggle", translated to Noir's monochrome tokens.
 * On: a filled bell that rings (damped swing, clapper lagging behind, sound waves).
 * Off: an outline bell, muted, with a slash drawn across it.
 */
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { motion } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import styles from "./BellToggle.module.css";

export interface BellToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string; // aria-label
  size?: number; // px, default 22
  disabled?: boolean;
  className?: string;
}

const BODY =
  "M6 8a6 6 0 0 1 12 0c0 4.5 1.41 5.96 2.74 7.33A1 1 0 0 1 20 17H4a1 1 0 0 1-.74-1.67C4.59 13.96 6 12.5 6 8";
const CLAPPER = "M10.27 21a2 2 0 0 0 3.46 0";
const WAVE_L = "M2.5 8.5c0-2.2.7-4.3 2-6";
const WAVE_R = "M21.5 8.5a10 10 0 0 0-2-6";

const RING_ROTATE = [0, 17, -14, 10, -7, 4, -2, 0];
const RING_CLAPPER = [0, 2.6, -2.2, 1.6, -1, 0.5, 0];
const RING = { duration: 0.82, ease: "easeOut" } as const;
const SWITCH = { type: "spring", duration: 0.3, bounce: 0 } as const;

export function BellToggle({ checked, onChange, label, size = 22, disabled, className }: BellToggleProps) {
  const reduce = useReduceMotion();
  const maskId = `bell-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  // Ring only on an off -> on transition, never on mount.
  const [ring, setRing] = useState(0);
  const prev = useRef(checked);
  useEffect(() => {
    if (checked && !prev.current) setRing((r) => r + 1);
    prev.current = checked;
  }, [checked]);
  const ringing = ring > 0 && checked && !reduce;

  return (
    <motion.button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`${styles.bell} ${className ?? ""}`}
      data-on={checked || undefined}
      style={{ "--bell-size": `${size}px` } as CSSProperties}
      onClick={() => onChange(!checked)}
      whileTap={reduce || disabled ? undefined : { scale: 0.88 }}
      transition={{ type: "spring", duration: 0.35, bounce: 0.45 }}
    >
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <defs>
          {/* luminance mask: cuts a gap around the slash so it reads on any background */}
          <mask id={maskId} maskUnits="userSpaceOnUse" x="-2" y="-2" width="28" height="28">
            <rect x="-2" y="-2" width="28" height="28" fill="white" />
            <motion.line
              x1="3" y1="3" x2="21" y2="21"
              stroke="black"
              strokeWidth={5}
              initial={false}
              animate={{ pathLength: checked ? 0 : 1 }}
              transition={reduce ? { duration: 0 } : SWITCH}
            />
          </mask>
        </defs>

        <g mask={`url(#${maskId})`}>
          <motion.g
            key={ring}
            style={{ originX: "50%", originY: "8%" }}
            initial={false}
            animate={ringing ? { rotate: RING_ROTATE } : { rotate: 0 }}
            transition={RING}
          >
            <motion.path
              d={BODY}
              fill="currentColor"
              initial={false}
              animate={{ fillOpacity: checked ? 1 : 0 }}
              transition={reduce ? { duration: 0 } : { duration: 0.2 }}
            />
            <motion.path
              d={CLAPPER}
              initial={false}
              animate={ringing ? { x: RING_CLAPPER } : { x: 0 }}
              transition={{ ...RING, delay: 0.055 }}
            />
          </motion.g>
        </g>

        {[WAVE_L, WAVE_R].map((d, i) => (
          <motion.path
            key={`${ring}-${i}`}
            d={d}
            initial={{ opacity: 0 }}
            animate={ringing ? { opacity: [0, 1, 0.2, 0.9, 0], x: i === 0 ? [0, -0.6, 0] : [0, 0.6, 0] } : { opacity: 0 }}
            transition={{ duration: 0.82, ease: "easeOut" }}
          />
        ))}

        <motion.line
          x1="3" y1="3" x2="21" y2="21"
          initial={false}
          animate={{ pathLength: checked ? 0 : 1, opacity: checked ? 0 : 1 }}
          transition={reduce ? { duration: 0 } : SWITCH}
        />
      </svg>
    </motion.button>
  );
}
