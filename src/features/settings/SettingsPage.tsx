import { useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, Lock } from "lucide-react";
import { Button, Input, Page, cx } from "../../components/ui";
import { RubberSegment, WarmTooltip, WheelPicker } from "../../components/reactbits";
import { useTheme, type ThemePref } from "../../app/theme";
import { SoundLibrary } from "../alarms/SoundLibrary";
import { useFocus, type BlockerMode, type FocusPhase } from "../focus/FocusContext";
import s from "./Settings.module.css";

const THEME_OPTIONS: { value: ThemePref; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];
const BLOCKER_OPTIONS: { value: BlockerMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "soft", label: "Soft" },
  { value: "strict", label: "Strict" },
];
const DURATION_ITEMS: Record<FocusPhase, number[]> = {
  focus: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 75, 90, 120],
  // Breaks pick in 5-minute steps: 5, 10, … 60.
  short: Array.from({ length: 12 }, (_, i) => (i + 1) * 5),
  long: Array.from({ length: 12 }, (_, i) => (i + 1) * 5),
};
const MIN_MINUTES = 1;
const MAX_MINUTES = 180;
const LONG_EVERY_ITEMS = [2, 3, 4, 5, 6, 7, 8];

/** Ensure the current value is selectable even if it was set elsewhere (e.g. the Focus quick-edit). */
const withValue = (items: number[], v: number) => (items.includes(v) ? items : [...items, v].sort((a, b) => a - b));

export function SettingsPage() {
  const theme = useTheme();
  const f = useFocus();

  return (
    <Page title="Settings">
      <Section title="Appearance">
        <Row label="Theme" hint="System follows Windows light/dark mode.">
          <RubberSegment label="Theme" options={THEME_OPTIONS} value={theme.pref} onChange={theme.setPref} />
        </Row>
      </Section>

      <Section title="Focus">
        {(["focus", "short", "long"] as const).map((p) => (
          <Row key={p} label={p === "focus" ? "Focus length" : p === "short" ? "Short break" : "Long break"}>
            <DurationControl items={DURATION_ITEMS[p]} value={f.durations[p]}
              label={p === "focus" ? "Focus length" : p === "short" ? "Short break length" : "Long break length"}
              onChange={(v) => f.setPhaseMinutes(p, v)} />
          </Row>
        ))}
        <Row label="Long break every" hint="Focus sessions before a long break.">
          <WheelPicker items={withValue(LONG_EVERY_ITEMS, f.longEvery)} value={f.longEvery} suffix="sessions" onChange={f.setLongEvery} />
        </Row>
        <Row label="Auto-start next phase" hint="Begin the break (or next focus) as soon as a phase ends.">
          <Switch checked={f.autoStart} onChange={f.setAutoStart} label="Auto-start next phase" />
        </Row>
        <Row label="Default blocker" hint="Soft can be switched off any time; Strict needs a 5-second hold to end early.">
          <RubberSegment size="sm" label="Default blocker mode" options={BLOCKER_OPTIONS} value={f.blockerDefault} onChange={f.setBlockerDefault} />
        </Row>
      </Section>

      <Section title="Sounds">
        <SoundLibrary />
      </Section>

      <Section title="Blocklist">
        <Placeholder icon={<Lock size={16} />} title="Site & app blocking arrives in the next phase">
          You'll be able to block domains and apps during focus sessions, with presets like Social and Games.
        </Placeholder>
      </Section>

      <Section title="Accounts">
        <Row label="Google Calendar" hint="Calendar sync coming soon.">
          <Button size="sm" disabled>Connect</Button>
        </Row>
        <Row label="Outlook" hint="Calendar sync coming soon.">
          <Button size="sm" disabled>Connect</Button>
        </Row>
      </Section>

      <Section title="About">
        <div className={s.about}>
          <span className={s.wordmark}>NOIR</span>
          <span className={s.version}>Noir v0.1.0</span>
        </div>
      </Section>
    </Page>
  );
}

/** Wheel of presets by default; "Type" swaps in a number field (1–180). Typed values join the wheel. */
function DurationControl({ items, value, onChange, label }: { items: number[]; value: number; onChange: (v: number) => void; label: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [extras, setExtras] = useState<number[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const wasTyping = useRef(false);
  useEffect(() => {
    if (typed !== null) inputRef.current?.select();
    else if (wasTyping.current) wrapRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus({ preventScroll: true });
    wasTyping.current = typed !== null;
  }, [typed !== null]);

  const wheelItems = withValue(Array.from(new Set([...items, ...extras])).sort((a, b) => a - b), value);
  const n = typed === null ? NaN : parseInt(typed, 10);
  const valid = Number.isFinite(n) && n >= MIN_MINUTES && n <= MAX_MINUTES;
  const apply = () => {
    if (!valid) return;
    if (!items.includes(n)) setExtras((x) => (x.includes(n) ? x : [...x, n]));
    if (n !== value) onChange(n);
    setTyped(null);
  };

  return (
    <div className={s.duration} ref={wrapRef}>
      {typed !== null ? (
        <form className={s.customForm} onSubmit={(e) => { e.preventDefault(); apply(); }}>
          <Input ref={inputRef} type="text" inputMode="numeric" maxLength={3} autoFocus
            className={s.customInput} value={typed} aria-label={`${label}, minutes (${MIN_MINUTES}–${MAX_MINUTES})`}
            aria-invalid={typed !== "" && !valid ? true : undefined}
            onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 3))}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTyped(null); } }} />
          <span className={s.customUnit}>min</span>
          <Button size="sm" variant="primary" type="submit" disabled={!valid}>Set</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setTyped(null)}>Cancel</Button>
        </form>
      ) : (
        <>
          <WheelPicker items={wheelItems} value={value} suffix="min" label={label} onChange={onChange} />
          <WarmTooltip content="Type a custom time">
            <button type="button" className={s.typeBtn} onClick={() => setTyped(String(value))} aria-label={`${label}: type a custom time`}>
              <Keyboard size={13} /> Type
            </button>
          </WarmTooltip>
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={s.section}>
      <h2 className={s.sectionTitle}>{title}</h2>
      <div className={s.sectionBody}>{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className={s.row}>
      <div className={s.rowText}>
        <div className={s.rowLabel}>{label}</div>
        {hint && <div className={s.rowHint}>{hint}</div>}
      </div>
      <div className={s.rowControl}>{children}</div>
    </div>
  );
}

function Placeholder({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className={s.placeholder}>
      <span className={s.placeholderIcon}>{icon}</span>
      <div>
        <div className={s.rowLabel}>{title}</div>
        <div className={s.rowHint}>{children}</div>
      </div>
    </div>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      className={cx(s.switch, checked && s.switchOn)} onClick={() => onChange(!checked)}>
      <span className={s.knob} />
    </button>
  );
}
