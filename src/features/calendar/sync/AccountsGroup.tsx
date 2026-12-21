/** Side panel group: each connected account with its calendars and show/hide toggles. */
import { Eye, EyeOff, Lock } from "lucide-react";
import { ColorDot, cx } from "../../../components/ui";
import { setCalendarShown } from "./engine";
import type { AccountRow, CalendarRow } from "./store";
import { PROVIDER_LABEL } from "./useSync";
import s from "../Calendar.module.css";

export function AccountsGroup({ accounts, calendars }: { accounts: AccountRow[]; calendars: CalendarRow[] }) {
  if (!accounts.length) return null;
  return (
    <section className={cx(s.sideSection, s.sideAccounts)} aria-label="Accounts">
      <h3 className={s.sideLabel}>Accounts</h3>
      {accounts.map((a) => {
        const cals = calendars.filter((c) => c.account_id === a.id);
        return (
          <div key={a.id} className={s.accountBlock}>
            <div className={s.accountHead} title={`${PROVIDER_LABEL[a.provider]} · ${a.email}`}>
              <span className={cx(s.srcSwatch, a.provider === "google" ? s.srcGoogle : s.srcOutlook)} aria-hidden />
              <span className={s.ellipsis}>{a.email || a.display_name}</span>
            </div>
            {cals.length === 0 && <p className={s.quiet}>No calendars</p>}
            {cals.map((c) => (
              <button key={c.id} type="button" className={cx(s.subjectRow, !c.visible && s.subjectOff)} aria-pressed={c.visible}
                title={`${c.visible ? "Shown" : "Hidden"} · click to ${c.visible ? "hide" : "show"}${c.can_write ? "" : " · read-only"}`}
                onClick={() => void setCalendarShown(c, !c.visible)}>
                <ColorDot color={c.color} />
                <span className={s.ellipsis}>{c.name}</span>
                {!c.can_write && <Lock size={11} className={s.calLock} aria-label="Read-only" />}
                {c.visible ? <Eye size={14} className={s.subjectEye} /> : <EyeOff size={14} className={s.subjectEye} />}
              </button>
            ))}
          </div>
        );
      })}
    </section>
  );
}
