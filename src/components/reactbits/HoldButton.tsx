/**
 * React Bits "Hold Button", translated to Noir's monochrome tokens.
 * Press and hold (pointer, Space or Enter): an inverted fill sweeps across the button
 * over `duration` ms. Releasing early rewinds it smoothly; completing fires `onComplete`.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useReduceMotion } from "../../lib/motion";
import styles from "./HoldButton.module.css";

export interface HoldButtonProps {
  onComplete: () => void;
  /** Hold duration in ms. Default 840. Strict focus uses ~5000. */
  duration?: number;
  children: ReactNode;
  variant?: "solid" | "outline" | "ghost";
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  /** Accessible label when children is an icon. */
  label?: string;
  className?: string;
  /** Screen-reader hint. Default "Press and hold to confirm". */
  hint?: string;
}

type Controls = { stop: () => void };
type Phase = "idle" | "holding" | "done";

const DRIFT = 10; // px a pointer may stray outside the button before the hold cancels
const EASE_OUT = [0.22, 1, 0.36, 1] as const;

export function HoldButton({
  onComplete,
  duration = 840,
  children,
  variant = "solid",
  size = "md",
  disabled,
  label,
  className,
  hint = "Press and hold to confirm",
}: HoldButtonProps) {
  const reduce = useReduceMotion();
  const hintId = useId();
  const progress = useMotionValue(0);
  const clipPath = useTransform(progress, (v) => `inset(0 ${(1 - v) * 100}% 0 0)`);

  const [phase, setPhaseState] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };
  const [pop, setPop] = useState(0);

  const anim = useRef<Controls | null>(null);
  const resetTimer = useRef<number | undefined>(undefined);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const mounted = useRef(true);

  const rewind = useCallback(() => {
    anim.current?.stop();
    const from = progress.get();
    anim.current = reduce
      ? animate(progress, 0, { duration: 0 })
      : animate(progress, 0, { duration: 0.2 + 0.3 * from, ease: EASE_OUT });
  }, [progress, reduce]);

  const start = useCallback(() => {
    if (disabled || phaseRef.current !== "idle") return;
    anim.current?.stop();
    setPhase("holding");
    const remaining = (1 - progress.get()) * Math.max(0, duration);
    anim.current = animate(progress, 1, {
      duration: remaining / 1000,
      ease: "linear",
      onComplete: () => {
        if (!mounted.current || phaseRef.current !== "holding") return;
        setPhase("done");
        setPop((n) => n + 1);
        onCompleteRef.current();
        resetTimer.current = window.setTimeout(() => {
          if (!mounted.current) return;
          setPhase("idle");
          rewind();
        }, 650);
      },
    });
  }, [disabled, duration, progress, rewind]);

  const cancel = useCallback(() => {
    if (phaseRef.current !== "holding") return;
    setPhase("idle");
    rewind();
  }, [rewind]);

  // Losing the window or tab mid-hold cancels it.
  useEffect(() => {
    const onHide = () => cancel();
    window.addEventListener("blur", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("blur", onHide);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [cancel]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      anim.current?.stop();
      window.clearTimeout(resetTimer.current);
    };
  }, []);

  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);

  const isHoldKey = (k: string) => k === " " || k === "Enter";

  return (
    <>
      <motion.button
        type="button"
        className={`${styles.btn} ${className ?? ""}`}
        data-variant={variant}
        data-size={size}
        data-phase={phase}
        aria-label={label}
        aria-describedby={hintId}
        disabled={disabled}
        animate={
          reduce
            ? undefined
            : phase === "holding"
              ? { scale: 0.97 }
              : pop > 0 && phase === "done"
                ? { scale: [0.97, 1.04, 1] }
                : { scale: 1 }
        }
        transition={phase === "done" ? { duration: 0.36, ease: EASE_OUT } : { type: "spring", duration: 0.3, bounce: 0.35 }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start();
        }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onPointerMove={(e) => {
          if (phaseRef.current !== "holding") return;
          const r = e.currentTarget.getBoundingClientRect();
          const out =
            e.clientX < r.left - DRIFT || e.clientX > r.right + DRIFT ||
            e.clientY < r.top - DRIFT || e.clientY > r.bottom + DRIFT;
          if (out) cancel();
        }}
        onKeyDown={(e) => {
          if (isHoldKey(e.key)) {
            e.preventDefault();
            if (!e.repeat) start();
          } else if (e.key === "Escape") {
            cancel();
          }
        }}
        onKeyUp={(e) => {
          if (isHoldKey(e.key)) {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={cancel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className={styles.label}>{children}</span>
        <motion.span className={styles.fill} style={{ clipPath }} aria-hidden="true">
          <span className={styles.label}>{children}</span>
        </motion.span>
      </motion.button>
      <span id={hintId} className={styles.srOnly}>
        {hint}
      </span>
    </>
  );
}
