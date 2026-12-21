/** Makes repeating tasks' copies: on launch and whenever the local date changes (read from the shared clock). */
import { useEffect, useRef } from "react";
import { useNow } from "../../lib/clock";
import { toDateKey } from "../../lib/dates";
import { ensureRepeats } from "./repeats";

export function RepeatHost() {
  const now = useNow(60_000);
  const day = toDateKey(now);
  const doneFor = useRef("");
  useEffect(() => {
    if (doneFor.current === day) return;
    // Marked only on success: after a failure the next minute's tick tries again.
    ensureRepeats(day).then(() => { doneFor.current = day; }, console.error);
  }, [day, now]);
  return null;
}
