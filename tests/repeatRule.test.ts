// Unit tests for repeating-task dates (pure functions). Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeRule, occursOn, plannedOn, type RepeatRule } from "../src/features/todos/repeatRule.ts";

const rule = (freq: RepeatRule["freq"], anchor: string, days: number[] = []): RepeatRule => ({ freq, anchor, days });

test("nothing before the anchor date", () => {
  assert.equal(occursOn(rule("daily", "2026-12-21"), "2026-12-20"), false);
  assert.equal(occursOn(rule("daily", "2026-12-21"), "2026-12-21"), true);
});

test("weekly keeps the anchor's weekday", () => {
  const r = rule("weekly", "2026-12-21"); // Monday
  assert.equal(occursOn(r, "2026-12-28"), true);
  assert.equal(occursOn(r, "2026-12-29"), false);
});

test("specific days of the week", () => {
  const r = rule("days", "2026-12-21", [1, 3, 5]); // Mon, Wed, Fri
  assert.deepEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-25", "2026-12-27"].map((k) => occursOn(r, k)),
    [true, false, true, true, false]);
});

test("monthly on the 31st falls on the last day of short months", () => {
  const r = rule("monthly", "2026-01-31");
  assert.equal(occursOn(r, "2026-02-28"), true);
  assert.equal(occursOn(r, "2026-02-27"), false);
  assert.equal(occursOn(r, "2026-04-30"), true);
  assert.equal(occursOn(r, "2026-05-31"), true);
  assert.equal(occursOn(r, "2026-05-30"), false);
});

test("yearly on 29 February falls on the 28th outside leap years", () => {
  const r = rule("yearly", "2028-02-29");
  assert.equal(occursOn(r, "2029-02-28"), true);
  assert.equal(occursOn(r, "2032-02-29"), true);
  assert.equal(occursOn(r, "2032-02-28"), false);
});

test("descriptions", () => {
  assert.equal(describeRule(rule("weekly", "2026-12-22")), "Every Tuesday");
  assert.equal(describeRule(rule("monthly", "2026-12-03")), "Monthly on the 3rd");
  assert.equal(describeRule(rule("monthly", "2026-12-11")), "Monthly on the 11th");
  assert.equal(describeRule(rule("yearly", "2026-07-04")), "Every 4 Jul");
  assert.equal(describeRule(rule("days", "2026-12-21", [1, 2, 3, 4, 5])), "Weekdays");
  assert.equal(describeRule(rule("days", "2026-12-21", [1, 3])), "Mon, Wed");
});

test("planned: only future days, skipping days that already have a copy", () => {
  const r = { id: "r1", ...rule("daily", "2026-12-20") };
  const days = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"];
  const got = plannedOn([r], [{ repeat_id: "r1", due_date: "2026-12-22" }], days, "2026-12-21").map((p) => p.date);
  assert.deepEqual(got, ["2026-12-23"]);
});

test("planned: respects the rule and the anchor", () => {
  const r = { id: "r2", ...rule("weekly", "2026-12-29") }; // Tuesdays from the 29th
  const days = ["2026-12-22", "2026-12-29", "2027-01-05", "2027-01-06"];
  assert.deepEqual(plannedOn([r], [], days, "2026-12-21").map((p) => p.date), ["2026-12-29", "2027-01-05"]);
});

test("plannedOn skips a day whose copy was moved to another day", () => {
  const r = { id: "r1", freq: "daily" as const, days: [], anchor: "2026-12-01" };
  const copies = [{ repeat_id: "r1", due_date: "2026-12-25", repeat_day: "2026-12-22" }];
  const got = plannedOn([r], copies, ["2026-12-22", "2026-12-23", "2026-12-25"], "2026-12-21").map((p) => p.date);
  assert.deepEqual(got, ["2026-12-23"]);
});
