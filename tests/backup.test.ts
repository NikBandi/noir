// Unit tests for the backup helpers (pure functions). Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatBackupSize, parseRestoreResult, reasonLabel, shouldRunDaily } from "../src/lib/backupFormat.ts";

test("daily backup runs once per day when enabled", () => {
  assert.equal(shouldRunDaily(true, null, "2026-12-21"), true);
  assert.equal(shouldRunDaily(true, "2026-12-20", "2026-12-21"), true);
  assert.equal(shouldRunDaily(true, "2026-12-21", "2026-12-21"), false);
  assert.equal(shouldRunDaily(false, null, "2026-12-21"), false);
});

test("sizes read plainly", () => {
  assert.equal(formatBackupSize(512), "512 B");
  assert.equal(formatBackupSize(2048), "2 KB");
  assert.equal(formatBackupSize(1536 * 1024), "1.5 MB");
});

test("reasons have labels", () => {
  assert.equal(reasonLabel("daily"), "Daily");
  assert.equal(reasonLabel("manual"), "Manual");
  assert.equal(reasonLabel("pre-update"), "Before update");
  assert.equal(reasonLabel("pre-restore"), "Before restore");
});

test("restore result marker parses", () => {
  assert.equal(parseRestoreResult(null), null);
  assert.deepEqual(parseRestoreResult("ok 1766300000000"), { ok: true, createdMs: 1766300000000 });
  assert.deepEqual(parseRestoreResult("ok"), { ok: true, createdMs: null });
  assert.deepEqual(parseRestoreResult("failed: the database is still in use"), { ok: false, reason: "the database is still in use" });
  assert.equal(parseRestoreResult("garbage"), null);
});
