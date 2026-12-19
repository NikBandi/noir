/** "That's the day." with a small ink stroke drawn under it, once per day (not on every remount). */
import { dayDoneLine } from "../../lib/voice";
import s from "./Moon.module.css";

let drawnOn = "";

export function DayDone({ className, as: Tag = "div" }: { className?: string; as?: "div" | "p" }) {
  const today = new Date().toDateString();
  const draw = drawnOn !== today;
  drawnOn = today;
  return (
    <Tag className={className}>
      <span className={s.dayDone}>
        {dayDoneLine()}
        {draw && (
          <svg className={s.stroke} viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden>
            <path d="M2 5.2C20 3.4 38 6.4 56 4.6S86 3.2 98 4.4" pathLength={1} />
          </svg>
        )}
      </span>
    </Tag>
  );
}
