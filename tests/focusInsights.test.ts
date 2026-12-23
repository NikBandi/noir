import { test } from "node:test";
import assert from "node:assert/strict";
import { bucketsFor, computeInsights, dayTimeline, weekLabel, weekStart } from "../src/features/focus/insights.ts";

const now = new Date(2026, 11, 23, 15, 0); // Wed 23 Dec 2026
const row = (at: Date, min: number, extra: Record<string, unknown> = {}) => ({
  id: String(at.getTime()), planned_min: 25, started_at: at.getTime(), ended_at: at.getTime() + min * 60_000,
  active_ms: min * 60_000, completed: 1, todo_title: null, subject_name: null, ...extra,
});

test("week buckets run Monday to Sunday and page by offset", () => {
  const w = bucketsFor("week", now);
  assert.equal(w.length, 7);
  assert.equal(new Date(w[0].start).getDay(), 1);
  assert.equal(new Date(w[6].start).getDay(), 0);
  assert.ok(w[2].isCurrent); // Wednesday
  const prev = bucketsFor("week", now, 1);
  assert.equal(prev[0].start, new Date(2026, 11, 14).getTime());
  assert.ok(prev.every((b) => !b.isCurrent));
  assert.equal(weekStart(new Date(2026, 11, 27)).getTime(), new Date(2026, 11, 21).getTime()); // Sunday -> its Monday
});

test("week labels across month and year edges", () => {
  assert.equal(weekLabel(now), "Dec 21 – 27, 2026");
  assert.equal(weekLabel(new Date(2027, 0, 1)), "Dec 28, 2026 – Jan 3, 2027");
  assert.equal(weekLabel(new Date(2026, 9, 1)), "Sep 28 – Oct 4, 2026");
});

test("months and years buckets", () => {
  assert.equal(bucketsFor("months", now).length, 12);
  assert.equal(bucketsFor("years", now).length, 5);
});

test("sessions land in the right bucket; the paged week only counts its own days", () => {
  const rows = [row(new Date(2026, 11, 23, 9), 30), row(new Date(2026, 11, 15, 9), 60), row(new Date(2020, 0, 1), 90)];
  assert.equal(Math.round(computeInsights(rows, "week", now).spanMinutes), 30);
  const last = computeInsights(rows, "week", now, 1);
  assert.equal(Math.round(last.spanMinutes), 60);
  assert.equal(Math.round(last.buckets[1].minutes), 60); // Tuesday 15 Dec
  assert.equal(Math.round(computeInsights(rows, "years", now).spanMinutes), 90);
});

test("daily average counts only days that have passed", () => {
  const rows = [row(new Date(2026, 11, 23, 9), 70)];
  assert.equal(Math.round(computeInsights(rows, "week", now).avgDailyMin * 3), 70); // Mon..Wed
  assert.equal(Math.round(computeInsights(rows, "months", now).avgDailyMin * 357), 70);
});

test("day timeline places focus and breaks, clips across midnight, and totals", () => {
  const day = new Date(2026, 11, 22);
  const rows = [
    row(new Date(2026, 11, 22, 12, 0), 60, { kind: "focus", blocker_mode: "strict", todo_title: "Essay" }),
    row(new Date(2026, 11, 22, 13, 0), 5, { kind: "short" }),
    row(new Date(2026, 11, 22, 23, 30), 60, { kind: "focus" }), // runs past midnight
    row(new Date(2026, 11, 21, 10, 0), 30, { kind: "focus" }), // another day
  ];
  const d = dayTimeline(rows, day);
  assert.equal(d.blocks.length, 3);
  assert.equal(d.blocks[0].title, "Essay");
  assert.equal(d.blocks[0].blocker, "strict");
  assert.equal(d.blocks[0].top, 0.5);
  assert.equal(d.blocks[1].kind, "short");
  assert.ok(Math.abs(d.blocks[2].top + d.blocks[2].height - 1) < 1e-9); // clipped at midnight
  assert.equal(Math.round(d.focusMinutes), 120);
  assert.equal(d.focusSessions, 2);
  assert.equal(Math.round(d.breakMinutes), 5);
  assert.equal(d.first, new Date(2026, 11, 22, 12, 0).getTime());
});
