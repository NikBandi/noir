// Unit tests for blocklist app-name normalisation. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeApp, normalizeMacApp, normalizeWindowsApp } from "../src/features/focus/appNames.ts";

test("windows app names", () => {
  assert.equal(normalizeWindowsApp("Discord"), "discord.exe");
  assert.equal(normalizeWindowsApp("C:\\Games\\Steam\\steam.exe"), "steam.exe");
  assert.equal(normalizeWindowsApp(""), null);
  assert.equal(normalizeWindowsApp("a;b"), null);
  assert.equal(normalizeApp("Slack", false), "slack.exe");
});

test("mac app names", () => {
  for (const [raw, want] of [["Discord", "discord"], [" Slack ", "slack"], ["Discord.app", "discord"], ["/Applications/Discord.app/", "discord"],
    ["steam.exe", "steam"], ["Google Chrome", "google chrome"], ["Battle.net", "battle.net"]]) {
    assert.equal(normalizeMacApp(raw), want, raw);
  }
  for (const bad of ["Finder", "Dock", "loginwindow", "WindowServer", "SystemUIServer", "Noir", "Noir.app", "", ".app", "..", "a;b", "Ünïcode"]) {
    assert.equal(normalizeMacApp(bad), null, bad);
  }
  assert.equal(normalizeApp("Slack", true), "slack");
});
