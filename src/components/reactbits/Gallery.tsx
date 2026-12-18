/**
 * Review-only demo of the React Bits components. Not wired into the app.
 * Mount it anywhere (e.g. temporarily in App.tsx) to try every component.
 */
import { useState, type ReactNode } from "react";
import { TimeWheel, WheelPicker, type TimeValue } from "./TimeWheel";
import { BellToggle } from "./BellToggle";
import { HoldButton } from "./HoldButton";
import { RubberSegment } from "./RubberSegment";
import styles from "./Gallery.module.css";

const pad = (n: number) => String(n).padStart(2, "0");

function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.title}>{title}</h2>
      <div className={styles.row}>{children}</div>
      {note && <p className={styles.note}>{note}</p>}
    </section>
  );
}

export function Gallery() {
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
  );
  const [time, setTime] = useState<TimeValue>({ hours: 7, minutes: 30 });
  const [time24, setTime24] = useState<TimeValue>({ hours: 21, minutes: 45 });
  const [mins, setMins] = useState(25);
  const [bellA, setBellA] = useState(true);
  const [bellB, setBellB] = useState(false);
  const [holds, setHolds] = useState(0);
  const [mode, setMode] = useState<"focus" | "short" | "long">("focus");
  const [view, setView] = useState<"day" | "week" | "month">("week");
  const [filter, setFilter] = useState<"all" | "today" | "upcoming" | "done">("all");

  const toggleTheme = (t: "light" | "dark") => {
    setTheme(t);
    document.documentElement.dataset.theme = t;
  };

  return (
    <div className={styles.gallery}>
      <header className={styles.header}>
        <h1 className={styles.h1}>React Bits / Noir</h1>
        <RubberSegment
          size="sm"
          label="Theme"
          value={theme}
          onChange={toggleTheme}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      </header>

      <Section title="Time Wheel" note={`12h value: ${pad(time.hours)}:${pad(time.minutes)} · 24h value: ${pad(time24.hours)}:${pad(time24.minutes)}`}>
        <TimeWheel value={time} onChange={setTime} label="Alarm time" />
        <TimeWheel value={time24} onChange={setTime24} use12h={false} minuteStep={5} label="Event start" />
      </Section>

      <Section title="Time Wheel · lg">
        <TimeWheel value={time} onChange={setTime} size="lg" label="Alarm time (large)" />
      </Section>

      <Section title="Wheel Picker" note={`${mins} min`}>
        <WheelPicker items={[5, 10, 15, 25, 50]} value={mins} onChange={setMins} suffix="min" />
        <WheelPicker items={[5, 10, 15, 25, 50]} value={mins} onChange={setMins} suffix="min" size="lg" />
      </Section>

      <Section title="Bell Toggle">
        <BellToggle checked={bellA} onChange={setBellA} label="Alarm 07:30" />
        <BellToggle checked={bellB} onChange={setBellB} label="Reminder" size={28} />
        <BellToggle checked={bellA} onChange={setBellA} label="Alarm (large)" size={36} />
        <BellToggle checked={false} onChange={() => {}} label="Disabled" disabled />
      </Section>

      <Section title="Hold Button" note={`Completed ${holds} time${holds === 1 ? "" : "s"}`}>
        <HoldButton onComplete={() => setHolds((n) => n + 1)} size="sm">Delete</HoldButton>
        <HoldButton onComplete={() => setHolds((n) => n + 1)} variant="outline">Disconnect</HoldButton>
        <HoldButton onComplete={() => setHolds((n) => n + 1)} variant="ghost">Hold me</HoldButton>
        <HoldButton onComplete={() => setHolds((n) => n + 1)} size="lg" duration={5000}>
          End session (5 s)
        </HoldButton>
        <HoldButton onComplete={() => {}} disabled>Disabled</HoldButton>
      </Section>

      <Section title="Rubber Segment">
        <RubberSegment
          label="Focus mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: "focus", label: "Focus" },
            { value: "short", label: "Short break" },
            { value: "long", label: "Long break" },
          ]}
        />
        <RubberSegment
          size="sm"
          label="Calendar view"
          value={view}
          onChange={setView}
          options={[
            { value: "day", label: "Day" },
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
        />
        <RubberSegment
          size="lg"
          label="Todo filter"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "today", label: "Today" },
            { value: "upcoming", label: "Upcoming" },
            { value: "done", label: "Done" },
          ]}
        />
      </Section>
    </div>
  );
}

export default Gallery;
